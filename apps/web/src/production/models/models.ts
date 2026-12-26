import * as z from "zod/mini";
import type { DataOf, Recipe } from "../../protocol";
import { PROVIDERS } from "../../protocol/providers";
import registry from "../../../../../providers/registry.json" with { type: "json" };
import catalogue from "./catalogue.json" with { type: "json" };

/** What a file can be used as. A provider may have a word of its own for each, which `uses` has. */
export type Role = "start_image" | "end_image" | "image_references" | "video_references" | "audio_references";

type Setting = { options?: string[]; usual?: string | number | boolean; required?: boolean };
type Entry = { id: string; name: string; makes: "video" | "image" | "audio"; accepts: Partial<Record<string, Setting>> };

export type Model = Entry & {
  /** Who makes it, by their id in the registry. */
  provider: string;
  /** What this provider calls each use of a file, where that isn't what everybody else does. */
  uses?: Readonly<Partial<Record<Role, string>>>;
  /** How many files it takes for a use, where the registry says so. */
  most?: Readonly<Partial<Record<Role, number>>>;
  /** It makes nothing without a picture to start on. */
  needsStart?: boolean;
  /** The registry has what it costs, so its price is worked out on this computer. Everybody else is sent the prompt and the files for a price. */
  isPricedHere?: boolean;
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
  /** The shot in rough 3D. Its camera and its timing go before everything else a model is to follow. */
  previs?: string | undefined;
  /** What the shot looks like later on, drawn from that shot in 3D: a still for each further beat, in their order. */
  stills?: readonly string[] | undefined;
  /** Clips the model is to follow, such as how somebody moves, in their order. */
  videos?: readonly string[] | undefined;
  /** A recorded performance of the line. A scratch voice doesn't count. */
  voice?: string | undefined;
  /** Other sounds for it to go by, in their order. They come after the voice. */
  audio?: readonly string[] | undefined;
};

/** Whose models the catalogue has. A shot goes to them until the director chooses somebody else for it. */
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
    return entry ? [{ ...entry, ...picked, provider: PROVIDER }] : [];
  }),
  ...entries.filter(({ id }) => !CURATED.some((picked) => picked.id === id)).map((entry) => ({ ...entry, provider: PROVIDER })),
];

/** Every word a provider has for a use, ours first. */
const WORDS: Readonly<Record<Role, readonly string[]>> = {
  start_image: ["start_image", "start_image_url", "first_frame_url"],
  end_image: ["end_image", "end_image_url", "last_frame_url"],
  image_references: ["image_references", "image_urls", "input_urls"],
  video_references: ["video_references", "video_urls", "video_url", "reference_video_urls"],
  audio_references: ["audio_references", "audio_urls", "audio_url"],
};
const ROLES = Object.keys(WORDS) as Role[];

/** What a file is used as, in our word for it, whatever its provider calls that. */
export const roleOf = (word: unknown): Role | undefined => ROLES.find((role) => WORDS[role].some((one) => one === word));

const LABELS: Readonly<Record<Role, string>> = { start_image: "Start frame", end_image: "End frame", image_references: "Reference image", video_references: "Video reference", audio_references: "Audio reference" };

/** The same for the director. */
export const roleLabel = (role: Role | undefined): string => (role ? LABELS[role] : "Reference");

const choice = z.object({ options: z.array(z.string()).check(z.minLength(1)), usual: z.string() });
/** The part of an entry in the registry that says which clips it makes. A length is what makes it one for clips. The rest is for the worker, which reads all of it strictly. */
const endpoint = z.object({
  label: z.optional(z.string()),
  good: z.optional(z.string()),
  settings: z.object({
    duration: z.union([z.object({ from: z.number(), to: z.number(), usual: z.number() }), choice]),
    resolution: z.optional(choice),
    aspect_ratio: z.optional(choice),
    generate_audio: z.optional(z.object({ usual: z.boolean() })),
  }),
  files: z.record(z.string(), z.object({ most: z.optional(z.number()), isNeeded: z.optional(z.boolean()) })),
  price: z.optional(z.unknown()),
});
const withEndpoints = z.object({ id: z.string(), http: z.object({ dialect: z.object({ endpoints: z.record(z.string(), z.unknown()) }) }) });

/** "Kling v4" for `kling/v4/image-to-video`. */
const nameIn = (path: string): string => path.split("/").slice(0, 2).join(" ").replace(/^./, (letter) => letter.toUpperCase());

/** What one provider makes clips with, from its own entry in the registry. An endpoint without a length makes something else. */
export function clipModelsIn(entry: unknown): Model[] {
  const { id: provider, http } = withEndpoints.safeParse(entry).data ?? {};
  return Object.entries(http?.dialect.endpoints ?? {}).flatMap(([id, raw]): Model[] => {
    const { label, good, settings, files, price } = endpoint.safeParse(raw).data ?? {};
    if (!provider || !settings || !files) return [];
    const { duration, ...others } = settings;
    const lengths = "options" in duration ? duration.options.map(Number) : [duration.from, duration.to];
    const uses = ROLES.flatMap((role) => {
      const word = WORDS[role].find((one) => Object.hasOwn(files, one));
      return word ? [{ role, word, ...files[word] }] : [];
    });
    return [{
      id, provider, name: label ?? nameIn(id), makes: "video", ...(good && { good }), seconds: [Math.min(...lengths), Math.max(...lengths)],
      accepts: { ...others, duration: "options" in duration ? duration : { usual: duration.usual }, ...Object.fromEntries(uses.map(({ role }) => [role, {}])) },
      // The smallest is good enough to judge a take by, and costs the least.
      ...(others.resolution && { set: { resolution: others.resolution.options[0] ?? others.resolution.usual } }),
      uses: Object.fromEntries(uses.map(({ role, word }) => [role, word])), most: Object.fromEntries(uses.flatMap(({ role, most }) => (most === undefined ? [] : [[role, most]]))),
      needsStart: uses.some(({ role, isNeeded }) => role === "start_image" && isNeeded), isPricedHere: price !== undefined,
    }];
  });
}

/** What the providers beside the catalogue make clips with. One that isn't switched on in this release isn't offered anywhere. */
export const elsewhere: readonly Model[] = registry.providers.filter(({ enabledByDefault }) => enabledByDefault).flatMap(clipModelsIn);

export const modelNamed = (id: string | undefined): Model | undefined => [...models, ...elsewhere].find((one) => one.id === id);

/** What to call a model where others have the same name: "Kling v4 at fal.ai". The catalogue's own need no more than theirs. */
export function fullName({ name, provider }: Model): string {
  const label = PROVIDERS.get(provider)?.label;
  return provider === PROVIDER || !label || name.includes(label) ? name : `${name} at ${label}`;
}

/** Everybody who can make a clip. */
export const filmers: readonly string[] = [...PROVIDERS.values()].filter(({ id, category, capabilities }) => category === "media" && capabilities.includes("video") && (id === PROVIDER || elsewhere.some(({ provider }) => provider === id))).map(({ id }) => id);

/** What a provider beside the catalogue makes a clip with. Nothing for the catalogue's own, where each shot gets the one that suits it. */
export const clipModelAt = (provider: string): Model | undefined => elsewhere.find((one) => one.provider === provider);

/** Why a model can't make this shot. Undefined when it can. */
export function missingFor({ id, needsStart }: Model, { voice, people, places, start }: Materials): string | undefined {
  if (needsStart && !start) return "Needs a picture to start on.";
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
  if (materials.previs) return shot.seconds > LONGEST_FLASH ? pick("kling4_0", "it follows a long shot in 3D") : pick("kling_4_0_flash", "it follows your shot in 3D");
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
  if (roles.size > 0) params.roles = Object.fromEntries([...roles].map(([asset, use]) => [asset, model.uses?.[use] ?? use]));
  return { params, referenceAssetIds: [...roles.keys()] };
}

/** What each file is for comes from `roles`, never from a setting. */
const MEDIA = /^(start_image|end_image|(image|video|audio)_references)$/;

/** The settings saved on a shot that this model takes, each with a value it allows and as it is sent. The rest were meant for another model. */
export function savedFor(model: Model, saved: Readonly<Record<string, unknown>>): Record<string, unknown> {
  const { accepts, seconds: [shortest, longest] = [0, Infinity] } = model;
  const taken = Object.entries(saved).flatMap(([name, value]): [string, unknown][] => {
    const setting = Object.hasOwn(accepts, name) && !MEDIA.test(name) ? accepts[name] : undefined;
    if (!setting) return [];
    const isWritten = typeof value === "string" || typeof value === "number";
    if (setting.options) {
      const option = isWritten ? String(value) : undefined;
      if (option === undefined || !setting.options.includes(option)) return [];
      return [[name, name === "duration" ? asChosen(model, option) : option]];
    }
    if (name === "duration") {
      const seconds = typeof value === "number" || (typeof value === "string" && /^\d+$/.test(value.trim())) ? Number(value) : NaN;
      return Number.isInteger(seconds) && seconds >= shortest && seconds <= longest ? [[name, seconds]] : [];
    }
    return typeof setting.usual === "boolean" && typeof value !== "boolean" ? [] : [[name, value]];
  });
  return Object.fromEntries(taken);
}

/** One of the lengths to choose from. The registry's are sent letter by letter, and the catalogue's as a number. */
const asChosen = ({ provider }: Model, option: string): string | number => (provider === PROVIDER ? Number(option) : option);

const MOST_PEOPLE = 3;
/** More pictures than this, and a model mixes them up. */
const MOST_STILLS = 6;
/** Whoever makes it takes clips to follow or a first frame, and turns down a job that has both. */
const TAKES_ONE_OR_THE_OTHER = /happy_?wan/;

/** What each file is for. The first use of a file counts, so none goes out twice. */
function rolesFor({ id, makes, provider, accepts, most }: Model, { start, end, people, places, previs, stills = [], videos = [], voice, audio = [] }: Materials): Map<string, Role> {
  const roles = new Map<string, Role>();
  const add = (asset: string | undefined, role: Role): void => {
    if (!asset || roles.has(asset) || [...roles.values()].filter((one) => one === role).length >= (most?.[role] ?? Infinity)) return;
    roles.set(asset, role);
  };
  if (id === "intone") {
    // It wants exactly two pictures, the person and then the place.
    add(people[0], "image_references");
    add(start ?? places[0], "image_references");
    add(voice, "audio_references");
    return roles;
  }
  const modes = accepts.mode?.options ?? [];
  const takesAll = makes === "image" || modes.includes("omni_reference");
  const clips = [...(previs && makes === "video" ? [previs] : []), ...videos];
  const follows = makes === "video" && accepts.video_references !== undefined && clips.length > 0;
  // The shot in 3D says where it starts and ends. Then the stills are there for how it looks, unless a model takes both.
  const isByReference = follows && accepts.image_references !== undefined && (TAKES_ONE_OR_THE_OTHER.test(id) || (previs !== undefined && !takesAll));
  if (accepts.start_image && !isByReference) add(start, "start_image");
  // Kling takes clips to follow in one mode and a last frame in another. The clip is what he put there himself.
  const hasEnd = !isByReference && !(follows && !takesAll && modes.includes("reference-to-video"));
  // A still of a later line shows how it looks from there on, and not where the shot ends. A model without references has no better use for it.
  const isLater = follows && accepts.image_references !== undefined && end !== undefined && stills.includes(end);
  if (accepts.end_image && start && hasEnd && !isLater) add(end, "end_image");
  // Everybody else has no use for more than the first and the last of them.
  if (follows && accepts.image_references) for (const still of [...(isByReference && start ? [start] : []), ...stills].slice(0, MOST_STILLS)) add(still, "image_references");
  // A first frame may show somebody from behind. Without their picture Kling makes up a face once they turn around.
  // An entry in the registry lists only what goes together.
  const takesPeople = takesAll || isByReference || provider !== PROVIDER || (modes.includes("reference-to-video") && ![...roles.values()].includes("end_image"));
  if (accepts.image_references && (roles.size === 0 || takesPeople)) {
    const isPlaceKnown = roles.size > 0 && !takesAll;
    for (const asset of [...people.slice(0, MOST_PEOPLE), ...(isPlaceKnown ? [] : places.slice(0, 1)), ...(makes === "image" ? [start] : [])]) add(asset, "image_references");
  }
  if (accepts.video_references) for (const clip of clips) add(clip, "video_references");
  if (accepts.audio_references) for (const sound of [voice, ...audio]) add(sound, "audio_references");
  return roles;
}

function modeFor(options: readonly string[], used: ReadonlySet<Role>): string | undefined {
  if (options.includes("omni_reference")) return used.size > 0 ? "omni_reference" : "t2v";
  // Its other modes change a clip that is there already.
  if (options.includes("generate")) return "generate";
  if (!options.includes("image-to-video")) return undefined;
  if (used.has("image_references") || used.has("video_references")) return "reference-to-video";
  return used.has("start_image") ? "image-to-video" : "text-to-video";
}

/** Whole seconds, never shorter than the shot if the model can help it. A clip that is too long is trimmed by the film. */
function lengthFor(model: Model, wanted: number): number | string {
  const { accepts, seconds: limits = [2, 15] } = model;
  const options = accepts.duration?.options?.toSorted((a, b) => Number(a) - Number(b));
  const chosen = options?.find((one) => Number(one) >= wanted) ?? options?.at(-1);
  if (chosen !== undefined) return asChosen(model, chosen);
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
