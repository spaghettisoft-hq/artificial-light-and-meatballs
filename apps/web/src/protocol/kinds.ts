// The entity kinds in docs/protocol.md. Change that file in the same commit as this one.
import * as z from "zod/mini";
import { wish } from "../cards/note";
import { scenePrevis } from "./engine";

const text = z.string();
const count = z.number().check(z.int());
const frames = count.check(z.nonnegative());
const maybe = z.optional;
/** The studio keeps a frame of a cut in 32 bits, and refuses a larger one. */
const cutFrame = frames.check(z.lte(0xffff_ffff));

export const box = z.object({ x: z.number(), y: z.number(), w: z.number(), h: z.number() });

const move = z.object({ from: box, to: box });
/** `offset` and `frames` come together, for a part of a longer move. */
const pan = z.object({ from: box, to: box, offset: maybe(frames), frames: maybe(frames) });
const params = z.record(text, z.unknown());

export const author = z.object({
  type: z.enum(["owner", "guest", "agent", "system"]),
  name: text,
});

const project = z.object({
  type: z.enum(["commercial", "presentation", "image", "meme"]),
  title: text,
  idea: maybe(text),
  stage: z.enum(["idea", "writing", "board", "production", "cut", "review", "done"]),
  workspace: z.enum(["studio", "private"]),
  fps: z.number().check(z.positive()),
  aspect: z.enum(["16:9", "9:16", "1:1", "4:5"]),
  targetFrames: maybe(count.check(z.positive())),
  brandId: maybe(text),
  /** The product it is filed under, when that isn't its kit's: the id of a product's first kit version. */
  productId: maybe(text),
  /** The campaign it is part of, in the same workspace. Read the kit with `kitOf`, which knows both. */
  campaignId: maybe(text),
  /** Whom ALM took from the cast for a role in the idea, such as "the host". */
  casting: maybe(z.array(z.object({ role: text, characterId: text }))),
  coverAssetId: maybe(text),
  mainCutId: maybe(text),
  /** What everything in it looks like, for a film whose kit doesn't say. */
  look: maybe(text),
  /** How somebody sounds in this film before it is recorded, by their id in the cast or else by their name as `plainName` has it. It goes before the voice on their sheet. */
  voices: maybe(z.record(text, z.object({ voiceId: text, speed: z.number() }))),
  /** The newest thing of the studio's in it that he has had in front of him, by the studio's own clock. Looking is no edit. */
  seenAt: maybe(text),
  archived: z.boolean(),
});

const pitchLine = z.object({
  id: text, speaker: maybe(text), text, action: maybe(text), kept: z.boolean(),
  /** The part it is in. */
  part: maybe(text),
  /** The row of the idea that a writer plays with it, such as `R5`. */
  row: maybe(text),
  /** Whose words these are: the id of a take, `owner` or `editor`. Only the one script says so. */
  from: maybe(text),
});

const pitch = z.object({
  round: z.number(),
  writer: z.object({ vendor: text, model: text }),
  title: text,
  premise: text,
  lines: z.array(pitchLine),
  why: text,
  status: z.enum(["writing", "ready", "failed", "picked", "passed"]),
  /** What happens, in order. A script has the really different ways a part could go: `instead` of it, or `after` it. */
  parts: maybe(
    z.array(
      z.object({
        id: text, name: text, what: text, rows: z.array(text), approach: maybe(text),
        others: maybe(z.array(z.object({ from: text, place: z.enum(["instead", "after"]), idea: text, lines: z.array(pitchLine) }))),
      }),
    ),
  ),
  /** Only the one script made from the takes of a round has this: the takes its lines come from. */
  madeFrom: maybe(z.array(text)),
  /** The names of all the parts it is going to have, before they are written. */
  outline: maybe(z.array(text)),
  /** What of the director's idea isn't in the script, and why. */
  left: maybe(z.array(z.object({ text, why: text }))),
  /** The scenes it is being cut into, as far as they are decided, each with the ids of its lines. The film's own come after that. */
  scenes: maybe(z.array(z.object({ title: text, camera: text, lines: z.array(text), again: maybe(z.boolean()) }))),
});

const reference = z.object({
  url: maybe(text),
  assetId: maybe(text),
  title: text,
  borrow: text,
});

/** A file, or words set in the brand's own type. Older kits have a plain string: an asset's id, or the words. */
const endCard = z.pipe(
  z.union([z.object({ assetId: text }), z.object({ text }), text]),
  z.transform((card): { assetId: string } | { text: string } =>
    typeof card !== "string" ? card : UUID.test(card) ? { assetId: card } : { text: card },
  ),
);

const scene = z.object({
  order: text,
  title: text,
  status: z.enum(["open", "revise", "approved"]),
  action: text,
  sound: text,
  frameAssetId: maybe(text),
  setId: maybe(text),
  source: maybe(z.object({ cutId: text, start: frames, end: frames })),
  minFrames: maybe(frames),
  /** What each character wears here, by their id, when it isn't their usual outfit. */
  outfits: maybe(z.record(text, text)),
  /**
   * The other ways this scene could go, each whole. `instead` takes its place, and `after` is one more scene behind it.
   * `by` is `owner`, `editor` or a vendor. `takeId` is the picture it had while it was up, and only the card writes it.
   */
  ways: maybe(
    z.array(
      z.object({
        id: text, by: text, what: text, place: z.enum(["instead", "after"]), action: text, camera: maybe(text),
        lines: z.array(z.object({ id: text, speaker: maybe(text), text, action: maybe(text) })), takeId: maybe(text),
      }),
    ),
  ),
  /** The way that is up now, in its lines and not in `ways`, and the script that all of them are from. */
  way: maybe(z.object({ id: text, by: text, pitchId: text, /** Once it was one of the others. */ what: maybe(text) })),
  /** The brand's own start or end that played here when the director approved it. An approved scene without one keeps the script's. */
  bookend: maybe(endCard),
  /** The scene in rough 3D, once he has asked for that. One that a newer release wrote counts as none here, and the scene still shows. */
  previs: z.catch(maybe(scenePrevis), undefined),
});

const advance = z.discriminatedUnion("type", [
  z.object({ type: z.literal("frames"), frames }),
  z.object({ type: z.literal("auto") }),
  z.object({ type: z.literal("cue"), label: maybe(text) }),
]);

const beat = z.object({
  sceneId: text,
  order: text,
  speaker: maybe(text),
  characterId: maybe(text),
  line: text,
  action: text,
  advance,
  gapFrames: frames,
  frameAssetId: maybe(text),
  move: maybe(move),
  gesture: maybe(text),
  alternates: z.array(z.object({ id: text, text, why: maybe(text), author })),
  voiceAssetId: maybe(text),
  /** How fast this line is said, against how its speaker talks. 1 is the same. */
  pace: maybe(z.number()),
  /** The line of a script it was made from: of the script itself, or of one of its other ways. */
  from: maybe(z.object({ pitchId: text, lineId: text })),
});

const shot = z.object({
  sceneId: text,
  order: text,
  beatIds: z.array(text),
  title: text,
  camera: text,
  prompt: text,
  characterIds: z.array(text),
  /** Whoever speaks in it and was taken out of the picture by hand. */
  leftOutIds: maybe(z.array(text)),
  setId: maybe(text),
  model: maybe(text),
  params,
  frames,
  pickedTakeId: maybe(text),
  /** Clips that show a model what to follow, in their order. */
  videoReferenceAssetIds: maybe(z.array(text)),
});

export const recipe = z.object({
  provider: text,
  model: text,
  prompt: text,
  params,
  referenceAssetIds: z.array(text),
  costCenticredits: maybe(count),
  lines: maybe(z.array(z.object({ beatId: text, text }))),
});

const take = z.object({
  shotId: text,
  number: count,
  assetId: maybe(text),
  jobId: maybe(text),
  recipe,
  status: z.enum(["waiting", "ready", "failed", "picked", "rejected"]),
  reason: maybe(text),
  /** What ALM's critic made of it, in one sentence. A pick of his goes before it. */
  critic: maybe(
    z.object({
      why: text, betterTakeId: maybe(text), untilMs: maybe(count), isWrong: maybe(z.boolean()),
      /** What would put it right: `postfx` here and for nothing, when the rest of it is good, or a new take. Nothing happens until he presses it. */
      fix: maybe(z.enum(["postfx", "regenerate"])),
      /** What there is to fix, in one short sentence. */
      fixNote: maybe(text),
      /** Where in the take that is: its first frame, and the first one after it. */
      frames: maybe(z.tuple([cutFrame, cutFrame]).check(z.refine(([from, to]) => from < to))),
    }),
  ),
});

const fraction = z.number().check(z.gte(0), z.lte(1));
/** What stays in a narrower frame. */
const focus = z.object({ x: fraction, y: fraction });
/** A stretch of the film, in frames. */
const span = { at: frames, frames };

const sectionBase = { id: text, frames, sceneId: maybe(text) };

export const section = z.discriminatedUnion("type", [
  z.object({
    ...sectionBase,
    type: z.literal("clip"),
    assetId: text,
    in: frames,
    fit: z.enum(["cover", "contain"]),
    muted: z.boolean(),
    focus: maybe(focus),
    /** Its first frame, held. */
    hold: maybe(z.boolean()),
  }),
  z.object({ ...sectionBase, type: z.literal("still"), assetId: text, move: maybe(pan), focus: maybe(focus) }),
  z.object({
    ...sectionBase,
    type: z.literal("card"),
    template: text,
    text: z.record(text, text),
    background: maybe(text),
    logoAssetId: maybe(text),
    /** An uploaded font for its words. */
    fontAssetId: maybe(text),
  }),
]);

const rights = z.enum(["cleared", "temp", "unknown", "blocked"]);

export const mix = z.object({
  tracks: z.array(
    z.object({
      id: text,
      role: z.enum(["dialogue", "effects", "music", "voice"]),
      name: text,
      clips: z.array(
        z.object({
          assetId: text,
          at: frames,
          in: frames,
          frames,
          gainDb: z.number(),
          fadeIn: frames,
          fadeOut: frames,
          sceneId: maybe(text),
        }),
      ),
      gainDb: z.number(),
      muted: z.boolean(),
      solo: z.boolean(),
    }),
  ),
  scores: z.array(z.object({ id: text, name: text, assetId: text, rights })),
  activeScoreId: maybe(text),
  /** Where the music is silent. */
  stops: maybe(z.array(z.object(span))),
  duckDb: z.number(),
  targetLufs: z.number(),
});

/** A typeface, with its file unless ALM brings it. */
const face = z.object({ family: text, assetId: maybe(text) });

const cut = z.object({
  name: text,
  number: count,
  parentId: maybe(text),
  /** The film this is another length, shape or size of. It is never another version, and it stays. */
  versionOf: maybe(text),
  /** How long a shorter version should be. */
  targetFrames: maybe(count),
  /** Only on a Short: which part of a longer cut it was taken from, in the frames of that cut and up to the one before `toFrame`. Its later versions keep it. */
  clip: maybe(z.object({ fromFrame: cutFrame, toFrame: cutFrame }).check(z.refine(({ fromFrame, toFrame }) => fromFrame < toFrame))),
  status: z.enum(["draft", "rendering", "ready", "approved"]),
  sections: z.array(section),
  mix,
  /** Words over the picture. */
  signs: maybe(z.array(z.object({ id: text, ...span, template: text, text: z.record(text, text) }))),
  /** These replace the ones made from the script. */
  captions: maybe(z.array(z.object({ id: text, ...span, text }))),
  /** The director listened to this cut and it sounds right. Only he sets it. */
  soundCheck: maybe(z.object({ at: text, note: maybe(text) })),
  renderAssetId: maybe(text),
  format: z.object({ width: count, height: count, fps: z.number() }),
  basis: z.record(text, count),
  /** The type and the colors its words were given when it was made. Without them they are ALM's own, whatever the kit says by now. */
  look: maybe(z.object({ head: maybe(face), small: maybe(face), read: maybe(face), ground: maybe(text), ink: maybe(text), accent: maybe(text) })),
});

const note = z.object({
  body: text,
  state: z.enum(["draft", "queued", "sent", "working", "done", "seen", "failed", "superseded"]),
  target: z.object({
    cutId: maybe(text),
    start: maybe(frames),
    end: maybe(frames),
    sceneId: maybe(text),
    beatId: maybe(text),
    shotId: maybe(text),
    region: maybe(box),
  }),
  source: z.enum(["owner", "guest", "agent", "panel"]),
  seat: maybe(text),
  severity: maybe(z.enum(["high", "medium", "low"])),
  reply: maybe(text),
  resultChangeId: maybe(text),
  dismissedWhy: maybe(text),
});

/** A place on a character's sheet. There is one of each view for an outfit, and one face for a feeling. */
const place = z.object({
  id: text,
  place: z.enum(["front", "threeQuarter", "side", "back", "face", "pose", "hands", "clip"]),
  /** For a face, so that an angry line finds the angry one. */
  feeling: maybe(z.enum(["neutral", "happy", "sad", "angry", "surprised", "afraid"])),
  label: maybe(text),
  outfitId: maybe(text),
  /** The picture he approved. A video in `clip`. */
  assetId: maybe(text),
  /** Pictures that could be here instead, and those that were. */
  candidateIds: z.array(text),
});

const color = z.object({ name: text, hex: text });
const outfit = z.object({ id: text, name: text, words: text });
/** What gets them right with a model. `proofAssetId` is a picture or a clip that shows it. */
const wayToGetThem = z.object({ id: text, provider: text, model: text, words: text, params: z.record(text, z.unknown()), referenceAssetIds: z.array(text), proofAssetId: maybe(text) });

/** The same person made another way, for another workspace. */
const look = z.object({
  id: text,
  name: text,
  /** The workspace it is made for. */
  productId: maybe(text),
  sheet: z.array(place),
  colors: maybe(z.array(color)),
  outfits: maybe(z.array(outfit)),
  usualOutfitId: maybe(text),
  recipes: maybe(z.array(wayToGetThem)),
});

const character = z.object({
  name: text,
  description: text,
  notes: z.array(z.object({ id: text, text, author, at: text })),
  wardrobe: text,
  mannerisms: text,
  referenceAssetIds: z.array(text),
  voice: maybe(
    z.object({ /** `scratch` is our own, and any other is a provider's id. */ engine: text, voiceId: text, speed: z.number() }),
  ),
  likeness: z.enum(["fictional", "consented", "parodyPending", "parodySigned", "blocked"]),
  sheet: maybe(z.array(place)),
  outfits: maybe(z.array(outfit)),
  /** What they wear when a scene names nothing. An outfit that is gone counts as none. */
  usualOutfitId: maybe(text),
  /** Sets that are props of theirs. */
  propIds: maybe(z.array(text)),
  colors: maybe(z.array(color)),
  heightCm: maybe(count.check(z.positive())),
  backstory: maybe(text),
  mood: maybe(text),
  wants: maybe(text),
  /** Who they are to the others. */
  relations: maybe(text),
  speechStyle: maybe(text),
  catchphrases: maybe(z.array(text)),
  neverSays: maybe(z.array(text)),
  /** How to say a name or a word. */
  sayAs: maybe(z.array(z.object({ word: text, as: text }))),
  /** For the finished film. `voice` is the one for the rough cut. Choosing one spends nothing. */
  productionVoice: maybe(z.object({ provider: text, voiceId: text, model: text, params: z.record(text, z.unknown()), direction: text })),
  recipes: maybe(z.array(wayToGetThem)),
  /** Words an agent suggests. He takes one over by writing it in its field, in one change with taking it out here. */
  proposals: maybe(z.array(z.object({ id: text, field: z.enum(["backstory", "mood", "wants", "relations", "speechStyle", "catchphrases", "neverSays"]), text, author }))),
  /** How far they are. Without one they are approved. An extra is in the background and needs no sheet. */
  stage: maybe(z.enum(["mockup", "approved", "extra"])),
  role: maybe(z.enum(["main", "minor"])),
  /** Ways they could look, in the order they were drawn. The one he takes becomes the front. `over` is the one he wanted another version of, and `note` a `Wish`. */
  mockups: maybe(z.array(z.object({ assetId: text, description: text, wardrobe: text, over: maybe(text), note: maybe(wish) }))),
  /** Other looks of the same person. The fields above are the first one. See `lookFor`. */
  looks: maybe(z.array(look)),
});

const set = z.object({
  name: text,
  category: z.enum(["location", "prop", "screen", "template"]),
  description: text,
  notes: text,
  /** The first picture is what the place looks like, before anything ALM drew. */
  referenceAssetIds: z.array(text),
  /** Who sits or stands where in it, seen from the front. A scene can say otherwise. */
  seating: maybe(text),
  /** The place as ALM drew it, with nobody in it. */
  emptyAssetId: maybe(text),
  /** The words it was drawn from. Without a picture they say that drawing it failed. */
  emptyFrom: maybe(text),
});

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

/** How far it may go. `never` is what is never shown or said. */
const tone = z.object({
  rating: maybe(z.enum(["G", "PG", "PG-13", "R"])),
  swearing: maybe(z.enum(["none", "bleeped", "free"])),
  never: maybe(z.array(text)),
});

const brand = z.object({
  name: text,
  version: count,
  /** The version this one was made from. */
  previousId: maybe(text),
  /** The first version of its product. The first version has none, and names the product. */
  productId: maybe(text),
  /** Absent means studio. */
  workspace: maybe(z.enum(["studio", "private"])),
  /** The picture that stands for the product inside ALM. A label, and no part of the kit's look. */
  iconAssetId: maybe(text),
  logoAssetIds: z.array(text),
  colors: z.array(color),
  fonts: z.array(text),
  voice: text,
  /** What everything in its films looks like and is made of. Every drawing and clip starts with it. */
  look: maybe(text),
  /** Pictures that show how everybody in its films is made. They go along with every drawing. */
  lookAssetIds: maybe(z.array(text)),
  /** What is funny here, what never is, and lines that got it right. */
  humor: maybe(text),
  /** What the product is, how somebody uses it, and what it looks like in a hand. */
  product: maybe(text),
  /** Pictures of it in use. The first goes along with a drawing that shows it. */
  productAssetIds: maybe(z.array(text)),
  claims: z.array(text),
  bannedWords: z.array(text),
  endCards: z.array(endCard),
  sonicAssetIds: z.array(text),
  taglines: maybe(z.array(text)),
  intro: maybe(endCard),
  outro: maybe(endCard),
  tone: maybe(tone),
  /** When to be serious. */
  serious: maybe(text),
  /** Who is usually in it, and where it usually plays. */
  castIds: maybe(z.array(text)),
  placeIds: maybe(z.array(text)),
});

/** What some projects of a workspace do differently. An empty field takes the workspace's. */
const campaign = z.object({
  name: text,
  /** Its workspace: the id of a product's first kit version. */
  productId: text,
  brief: maybe(text),
  tone: maybe(tone),
  /** Goes after the workspace's own words. */
  look: maybe(text),
  lookAssetIds: maybe(z.array(text)),
  humor: maybe(text),
  voice: maybe(text),
  serious: maybe(text),
  taglines: maybe(z.array(text)),
  castIds: maybe(z.array(text)),
  placeIds: maybe(z.array(text)),
  outro: maybe(endCard),
  archived: maybe(z.boolean()),
});

const asset = z.object({
  sha256: text,
  name: text,
  mime: text,
  bytes: count,
  media: z.enum(["video", "image", "audio", "document"]),
  width: maybe(count),
  height: maybe(count),
  frames: maybe(count),
  fps: maybe(z.number()),
  durationMs: maybe(z.number()),
  rights,
  rightsNote: maybe(text),
  origin: z.enum(["upload", "generated", "import", "render", "scratch"]),
  sourceUrl: maybe(text),
  silentOnly: z.boolean(),
  /** A photo of a real person. It may go along to make them, and is never a character's chosen picture. */
  photoOfPerson: maybe(z.boolean()),
  workspace: z.enum(["studio", "private"]),
  tags: z.array(text),
  derived: z.object({ poster: maybe(text), proxy: maybe(text), peaks: maybe(text), strip: maybe(text), sound: maybe(text) }),
  madeFrom: maybe(z.array(text)),
});

/** What a provider's filter had against something, as the providers themselves call it. */
export const moderation = z.enum(["nsfw", "content_policy", "ip_detected", "safety_filter"]);
export type Moderation = z.infer<typeof moderation>;

const paid = z.object({
  provider: text,
  model: text,
  approvalId: maybe(text),
  quoteCenticredits: count,
  reservedCenticredits: count,
  chargedCenticredits: maybe(count),
  providerJobId: maybe(text),
  state: z.enum(["quoted", "approved", "reserved", "submitted", "succeeded", "failed", "refunded", "unknown"]),
  /** It cost more than was set aside, and the provider waits until the director lets it go on. */
  stoppedProvider: maybe(z.boolean()),
  /** It wasn't sent, because a file it uses isn't the one it was priced with any more. Only another yes may try it again. */
  referenceChanged: maybe(z.boolean()),
  /** The provider's filter turned it down for what is in it. The same would be turned down again, so only another yes may try it. */
  moderation: maybe(moderation),
});

const job = z.object({
  type: text,
  input: z.record(text, z.unknown()),
  status: z.enum(["queued", "running", "succeeded", "failed", "cancelled"]),
  progress: maybe(z.object({ fraction: maybe(z.number()), message: maybe(text) })),
  result: maybe(z.record(text, z.unknown())),
  error: maybe(text),
  attempt: count,
  /** It waits until then. `progress` says for what. */
  notBefore: maybe(text),
  paid: maybe(paid),
});

const approval = z.object({
  provider: text,
  shotIds: z.array(text),
  /** Lines to be spoken. Left out when there are none. */
  beatIds: maybe(z.array(text)),
  /** The director allowed this elsewhere, for any shot. */
  standing: maybe(z.boolean()),
  capCenticredits: count,
  basis: text,
  status: z.enum(["requested", "approved", "declined", "expired", "spent"]),
  expiresAt: text,
  reservedCenticredits: count,
  spentCenticredits: count,
  reason: text,
  /** What the director said when he decided it by voice, to Splicey. */
  words: maybe(text),
});

export const kinds = {
  project,
  pitch,
  reference,
  scene,
  beat,
  shot,
  take,
  cut,
  note,
  character,
  set,
  brand,
  campaign,
  asset,
  job,
  approval,
} as const;
