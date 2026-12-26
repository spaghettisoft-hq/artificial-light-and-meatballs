// What the ALM Engine is asked for, as docs/protocol.md has it. `crates/core/src/engine.rs` has the same shapes, and
// `fixtures/engine` holds both to them.
import * as z from "zod/mini";
import { PROVIDERS } from "./providers";

const text = z.string();
const uuid = z.guid();
const number = z.number();
const whole = z.int().check(z.nonnegative());
const maybe = z.optional;
/** Words for the director. */
const sentence = text.check(z.refine((words) => words.trim() !== "", "It says nothing."));

/** The version of these shapes that this release makes. */
const version = z.literal(1);
const MOST_THINGS = 200;
/** How much code somebody can bring along, in bytes. */
const MOST_CODE = 64 * 1024;
const code = text.check(z.refine((source) => source.trim() !== "" && new TextEncoder().encode(source).length <= MOST_CODE, "Code is up to 64 KB, and not empty."));
const areIds = (all: readonly { id: string }[]): boolean => all.every(({ id }) => id.trim() !== "") && new Set(all.map(({ id }) => id)).size === all.length;
const OWN_IDS = "Each needs an id of its own.";

/** To the right, up and towards the camera, in meters. */
const point = z.tuple([number, number, number]);
/** H.264 takes only even sides. */
const side = z.int().check(z.gte(16), z.lte(3840), z.multipleOf(2));

/** From head to feet, from the waist up, from the chest up, or only the face. */
export const SHOT_SIZES = ["WS", "MS", "MCU", "CU"] as const;
export const CAMERA_MOVES = ["static", "pushIn", "pullOut", "dollyTrack", "orbit", "pan", "tilt", "crane"] as const;
/** In millimeters on a full-frame camera. */
export const LENSES = { min: 24, max: 85 } as const;

/**
 * The camera as a director says it. Each part that is there changes what comes before it: the `lens` the angle, the
 * `size` how far away the camera is, and the `move` goes on top of the path that `camera` has.
 */
const framing = z.strictObject({
  /** The id of who or what it is about. Without one, the first person, or else the first thing. */
  subject: maybe(text),
  size: maybe(z.enum(SHOT_SIZES)),
  lens: maybe(number.check(z.gte(LENSES.min), z.lte(LENSES.max))),
  move: maybe(z.enum(CAMERA_MOVES)),
});
export type PrevisFraming = z.infer<typeof framing>;

/** How long and how large a previs is, and what its camera does. */
export const shotSpec = z
  .strictObject({
    /** The planned shot it is for. */
    shotId: maybe(uuid),
    width: side,
    height: side,
    fps: number.check(z.positive(), z.lte(120)),
    frames: z.int().check(z.gte(1), z.lte(3600)),
    /**
     * Where the camera is at some frames, the first of them 0. In between it moves evenly. `fov` is from the bottom of the picture to its
     * top, in degrees. Only a shot with a `framing` can do without.
     */
    camera: maybe(z.array(z.strictObject({ at: whole, position: point, target: point, fov: number.check(z.gt(0), z.lt(180)) }))),
    framing: maybe(framing),
  })
  .check(
    z.refine(({ camera, framing: said }) => camera !== undefined || said !== undefined, "A previs needs a camera, or a framing to find one."),
    z.refine(
      ({ camera, frames }) => camera === undefined || camera[0]?.at === 0 && camera.every(({ at }, index) => at < frames && (index === 0 || at > (camera[index - 1]?.at ?? 0))),
      "The camera needs a place at frame 0, and any others after it in order, before the end.",
    ),
  );
export type ShotSpec = z.infer<typeof shotSpec>;

const meters = number.check(z.gte(1), z.lte(100));
const isOver = (one: PrevisOpening, other: PrevisOpening): boolean =>
  one.wall === other.wall && Math.abs(one.at - other.at) < (one.width + other.width) / 2 && (one.sill ?? 0) < (other.sill ?? 0) + other.height && (other.sill ?? 0) < (one.sill ?? 0) + one.height;

const opening = z
  .strictObject({
    type: z.enum(["window", "door"]),
    /** As seen from the front, where the camera usually is. */
    wall: z.enum(["back", "front", "left", "right"]),
    /** Its middle: how far to the right on the back and the front wall, and how far towards the front on the others. */
    at: number,
    width: number.check(z.positive()),
    height: number.check(z.positive()),
    /** How high its bottom is. A door has none. */
    sill: maybe(number.check(z.nonnegative())),
  })
  .check(z.refine(({ type, sill }) => type === "window" || !sill, "A door stands on the floor."));
export type PrevisOpening = z.infer<typeof opening>;

/** Four walls, a floor and a ceiling around the middle of the floor, with no gap but its openings. In meters. */
const room = z
  .strictObject({
    width: meters,
    depth: meters,
    height: meters,
    /** Of the walls. */
    color: maybe(text),
    floor: maybe(text),
    ceiling: maybe(text),
    /** Panels along the bottom of the walls. */
    wainscot: maybe(z.strictObject({ height: number.check(z.positive()), color: maybe(text) })),
    openings: maybe(z.array(opening).check(z.maxLength(20))),
  })
  .check(
    z.refine(({ wainscot, height }) => wainscot === undefined || wainscot.height < height, "The panels on a wall end below the ceiling."),
    z.refine(
      ({ openings = [], width, depth, height }) =>
        openings.every((one) => Math.abs(one.at) + one.width / 2 <= (one.wall === "back" || one.wall === "front" ? width : depth) / 2 && (one.sill ?? 0) + one.height <= height),
      "A window or a door is inside its wall.",
    ),
    z.refine(({ openings = [] }) => openings.every((one, index) => !openings.slice(0, index).some((other) => isOver(one, other))), "Windows and doors don't lie over each other."),
  );
export type PrevisRoom = z.infer<typeof room>;

/** What a thing that faces the camera has in `facing`. */
const CAMERA = "camera";

/** Where something is, by what is there already: the ids of things before it in the list. Left and right are as seen from the front. */
const placement = z
  .strictObject({
    on: maybe(text),
    leftOf: maybe(text),
    rightOf: maybe(text),
    inFrontOf: maybe(text),
    behind: maybe(text),
    /** What it is turned to: any other thing, or `camera`. */
    facing: maybe(text),
    /** How far apart they are, in meters. */
    gap: maybe(number.check(z.gte(0), z.lte(50))),
  })
  .check(
    z.refine((place) => nextTo(place).length > 0 || place.facing !== undefined, "A place names something."),
    z.refine(({ leftOf, rightOf, inFrontOf, behind }) => !(leftOf !== undefined && rightOf !== undefined) && !(inFrontOf !== undefined && behind !== undefined), "It can't be on both sides at once."),
  );
export type PrevisPlacement = z.infer<typeof placement>;

/** The things that a `place` puts something next to. */
export const nextTo = ({ on, leftOf, rightOf, inFrontOf, behind }: PrevisPlacement): string[] => [on, leftOf, rightOf, inFrontOf, behind].filter((id) => id !== undefined);

export const MOTIONS = ["idle", "walk", "sit", "reach", "wave", "jump"] as const;
export type PrevisMotion = (typeof MOTIONS)[number];

/** Something in the scene. `rotation` is around each axis, in degrees. */
export const previsAsset = z.strictObject({
  id: text,
  name: text,
  source: z.discriminatedUnion("type", [
    /** A plain body that stands for somebody or something. */
    z.strictObject({ type: z.literal("shape"), shape: z.enum(["box", "sphere", "capsule", "plane"]), color: maybe(text) }),
    /** A picture from the library on a flat card. */
    z.strictObject({ type: z.literal("picture"), assetId: uuid }),
    /** A person with joints, 1.78 meters tall. A `walk` goes on in the direction they face. */
    z.strictObject({ type: z.literal("mannequin"), motion: maybe(z.enum(MOTIONS)), color: maybe(text) }),
    /** Soft smoke or light that comes from one place. */
    z.strictObject({ type: z.literal("particles"), effect: z.enum(["smoke", "exhaust", "fire", "magic"]), color: maybe(text) }),
  ]),
  /** The middle of a shape or a picture, and where a person stands. With a `place` that says where it goes, it is how far from there, and can be left out. */
  position: maybe(point),
  rotation: maybe(point),
  scale: maybe(point),
  place: maybe(placement),
});
export type PrevisAsset = z.infer<typeof previsAsset>;

const control = { id: text, label: text };
/** Something that the director can turn without touching the code. */
export const previsControl = z.discriminatedUnion("type", [
  z.strictObject({ ...control, type: z.literal("number"), min: number, max: number, value: number }).check(z.refine(({ min, max, value }) => min <= value && value <= max, "It stands past its end.")),
  z.strictObject({ ...control, type: z.literal("color"), value: text }),
  z.strictObject({ ...control, type: z.literal("toggle"), value: z.boolean() }),
  z.strictObject({ ...control, type: z.literal("choice"), options: z.array(text), value: text }).check(z.refine(({ options, value }) => options.includes(value), "That choice isn't there.")),
]);
export type PrevisControl = z.infer<typeof previsControl>;

/** Whether each thing has a place, and goes only by things that are there. */
function arePlaced(assets: readonly PrevisAsset[]): boolean {
  const all = new Set(assets.map(({ id }) => id));
  const before = new Set<string>();
  return assets.every(({ id, position, place }) => {
    const near = place ? nextTo(place) : [];
    const { facing } = place ?? {};
    const isPlaced = (position !== undefined || near.length > 0) && near.every((one) => before.has(one)) && (facing === undefined || facing === CAMERA || (facing !== id && all.has(facing)));
    before.add(id);
    return isPlaced;
  });
}

/** A shot in rough 3D: what stands where, and how the camera moves. */
export const previsSpec = z.strictObject({
  version,
  shot: shotSpec,
  /** Without one it plays on an open floor. */
  room: maybe(room),
  assets: z.array(previsAsset).check(z.maxLength(MOST_THINGS), z.refine(areIds, OWN_IDS), z.refine(arePlaced, "Each thing needs a position, or a place that goes by things before it.")),
  /** Code that builds or moves what the list can't say. It runs in a sandbox without a network. */
  module: maybe(z.strictObject({ source: code })),
  controls: maybe(z.array(previsControl).check(z.maxLength(MOST_THINGS), z.refine(areIds, OWN_IDS))),
}).check(z.refine(({ shot: { framing: said }, assets }) => said?.subject === undefined || assets.some(({ id }) => id === said.subject), "The camera is on something that is there."));
export type PrevisSpec = z.infer<typeof previsSpec>;

/** One way to draw the same frames. `clay` is all one neutral gray, and `depth` how far everything is from the camera, white near and black far. */
export const PASSES = ["color", "clay", "depth"] as const;
export type PrevisPass = (typeof PASSES)[number];

const areInOrder = (frames: readonly number[]): boolean => frames.every((frame, index) => index === 0 || frame > (frames[index - 1] ?? 0));
const keyframes = z.array(whole).check(z.maxLength(100), z.refine(areInOrder, "Each frame once, and in order."));

/** Something about a shot that won't look right, and what to do about it. */
export const previsDiagnostic = z.object({
  kind: z.enum(["outOfFrame", "cameraInWall", "cameraInThing", "outsideRoom"]),
  /** The id of the thing in the spec that it is about. */
  thing: maybe(text),
  /** The first frame and the last one, which counts too. */
  from: whole,
  to: whole,
  what: text,
  fix: text,
});
export type PrevisDiagnostic = z.infer<typeof previsDiagnostic>;

/** What stands for a scene until it has a take: its drawings and stills, or the shot in 3D. */
const VISUAL_MODES = ["keyframe", "previs-3d"] as const;

/** What a scene has in `previs`: how Rough Cut shows it, its shot in 3D, and what was last made from that. */
export const scenePrevis = z
  .object({
    mode: z.enum(VISUAL_MODES),
    spec: previsSpec,
    assetId: maybe(text),
    clayAssetId: maybe(text),
    depthAssetId: maybe(text),
    /** One for each of `keyframeFrames`. */
    keyframeAssetIds: maybe(z.array(text)),
    keyframeFrames: maybe(z.array(whole)),
    diagnostics: maybe(z.array(previsDiagnostic)),
    /** It was drawn without the graphics card. */
    usedSoftwareGl: maybe(z.boolean()),
    /** Which spec all of that shows. See `previsMark`. */
    mark: maybe(text),
  })
  .check(z.refine(({ keyframeAssetIds = [], keyframeFrames = [] }) => keyframeAssetIds.length === keyframeFrames.length && areInOrder(keyframeFrames), "There is one picture for each frame."));
export type ScenePrevis = z.infer<typeof scenePrevis>;

const from = { id: text, input: text };
/** `input` and `over` are the ids of nodes. */
export const fxNode = z.discriminatedUnion("type", [
  z.strictObject({ id: text, type: z.literal("source"), assetId: uuid }),
  /** `exposure` is in stops. */
  z.strictObject({ ...from, type: z.literal("grade"), exposure: number, contrast: number, saturation: number }),
  z.strictObject({ ...from, type: z.literal("bloom"), threshold: number, amount: number }),
  /** The same seed gives the same grain. */
  z.strictObject({ ...from, type: z.literal("grain"), amount: number, seed: whole.check(z.lt(2 ** 32)) }),
  z.strictObject({ ...from, type: z.literal("vignette"), amount: number }),
  z.strictObject({ ...from, type: z.literal("blend"), over: text, mode: z.enum(["normal", "add", "multiply", "screen"]), amount: number }),
  /** A shader of its own, in a sandbox. There is one in a stack at most. */
  z.strictObject({ ...from, type: z.literal("wgsl"), source: code, uniforms: maybe(z.record(text, number)) }),
]);
export type FxNode = z.infer<typeof fxNode>;

const takes = (node: FxNode): string[] => (node.type === "source" ? [] : node.type === "blend" ? [node.input, node.over] : [node.input]);

/** Effects over a picture or a clip. A stack that was used is never changed. The next one is a new version of it. */
export const fxStack = z
  .strictObject({
    version,
    /** Which version of which stack this is. */
    ref: z.strictObject({ id: uuid, number: z.int().check(z.gte(1), z.lt(2 ** 32)), /** The one it was made from. */ previousId: maybe(uuid) }),
    /** In the order they are worked out. Each takes only what comes before it, so nothing goes in a circle. */
    nodes: z.array(fxNode).check(z.maxLength(MOST_THINGS), z.refine(areIds, OWN_IDS)),
    /** The node whose picture is the result. */
    output: text,
  })
  .check(
    z.refine(({ nodes }) => nodes.every((node, index) => takes(node).every((id) => nodes.slice(0, index).some((one) => one.id === id))), "An effect takes only the pictures of nodes that come before it."),
    z.refine(({ nodes, output }) => nodes.some(({ id }) => id === output), "The output is one of the nodes."),
    z.refine(({ nodes }) => nodes.filter(({ type }) => type === "wgsl").length <= 1, "A stack has one shader of its own at most."),
  );
export type FxStack = z.infer<typeof fxStack>;

/** The most scenes that one `inspect` job checks. */
export const MOST_CHECKED = 500;
/** The most that one answers with. */
export const MOST_FINDINGS = 2000;

/** The input of each job of the ALM Engine. All of it is done on this machine, for nothing. */
export const engineInputs = {
  previs: z
    .strictObject({
      spec: previsSpec,
      /** The scene that gets what is made, as long as it still has this very spec. */
      sceneId: maybe(uuid),
      /** How the scene was shown when somebody asked. Then it only gets what is made while it still is. */
      mode: maybe(z.enum(VISUAL_MODES)),
      /** `color` is always made. */
      passes: maybe(z.array(z.enum(PASSES)).check(z.refine((all) => new Set(all).size === all.length, "Each pass once."))),
      /** The frames that are kept as pictures too, in order. */
      keyframeFrames: maybe(keyframes),
    })
    .check(z.refine(({ spec, keyframeFrames = [] }) => (keyframeFrames.at(-1) ?? 0) < spec.shot.frames, "It keeps frames of its own.")),
  postfx: z.strictObject({ stack: fxStack }),
  inspect: z.strictObject({
    assetIds: maybe(z.array(uuid).check(z.minLength(1), z.maxLength(8), z.refine((all) => new Set(all).size === all.length, "Each picture once."))),
    /** The scenes that are checked before anybody shoots them: their stills, and whether those still go together. */
    sceneIds: maybe(z.array(uuid).check(z.minLength(1), z.maxLength(MOST_CHECKED), z.refine((all) => new Set(all).size === all.length, "Each scene once."))),
    /** What to look for. Without it, whatever is plainly wrong. */
    question: maybe(text.check(z.refine((asked) => asked.trim() !== "" && [...asked].length <= 2000, "A question has 1 to 2000 characters."))),
    /** A model on this machine that looks at them. Without one they are only measured. */
    provider: maybe(text.check(z.refine((id) => PROVIDERS.get(id)?.isLocal === true && PROVIDERS.get(id)?.capabilities.includes("images") === true, "Pick a local model that can look at pictures."))),
  }).check(z.refine(({ assetIds, sceneIds }) => assetIds !== undefined || sceneIds !== undefined, "Say which pictures or scenes.")),
} as const;
export type EngineJob = keyof typeof engineInputs;
export type EngineInputs = { [T in EngineJob]: z.infer<(typeof engineInputs)[T]> };

const INSPECT_CODES = [
  /** What is measured in a picture. */
  "blackBorders", "blackPicture", "wrongShape", "tooSmall", "unreadable",
  /** What the solver said about the shot in 3D, as in `PrevisDiagnostic`. */
  "outOfFrame", "cameraInWall", "cameraInThing", "outsideRoom",
  /** The shot in 3D isn't the one that was filmed, or a line has no frame in it. */
  "oldPrevis", "missingKeyframe",
  /** A still was drawn before something that it follows changed, or without it. */
  "staleStill", "looseStill", "missingStill",
  /** A line has only a rough frame of the 3D clip. */
  "unstyledBeat",
  /** What a model on this machine saw. */
  "placeDrift", "castDrift", "otherFlaw",
  /** Nobody could look at the stills. They were measured all the same. */
  "notLookedAt",
] as const;
export type InspectCode = (typeof INSPECT_CODES)[number];

/** What one press does about a finding. The page does it, and only when the director presses. */
const inspectFix = z.strictObject({
  /** `rechain` draws a still again after the first one of its set, and `redraw` one that follows nothing. Both make a new take. */
  kind: z.enum(["rechain", "addKeyframe", "rerenderPrevis", "redraw"]),
  label: sentence,
  sceneId: maybe(uuid),
  beatId: maybe(uuid),
  shotId: maybe(uuid),
});
export type InspectFix = z.infer<typeof inspectFix>;

/** Something to see to before the shoot. */
const inspectFinding = z.strictObject({
  /** The same finding about the same thing has the same one each time. */
  id: text,
  code: z.enum(INSPECT_CODES),
  severity: z.enum(["error", "warn", "info"]),
  message: sentence,
  sceneId: maybe(uuid),
  beatId: maybe(uuid),
  assetId: maybe(uuid),
  fix: maybe(inspectFix),
});
export type InspectFinding = z.infer<typeof inspectFinding>;

/** What an `inspect` job answers with. Nothing in it changes a scene, a still or a take. */
export const inspectResult = z.strictObject({
  /** In the order of the film. Empty when nothing is wrong. */
  findings: z.array(inspectFinding).check(z.maxLength(MOST_FINDINGS), z.refine(areIds, OWN_IDS)),
  /** What each scene looked like when it was checked. See `sceneMark`. */
  marks: maybe(z.record(uuid, text)),
  /** The model on this machine that looked at the stills, if one did. */
  lookedBy: maybe(text),
});
export type InspectResult = z.infer<typeof inspectResult>;

const license = z.strictObject({ /** By its SPDX name, such as `Apache-2.0`. */ spdx: text, url: text });
/** What ALM recommends by itself has to be free to use in a commercial, code and model alike. */
const CLEAN: readonly string[] = ["Apache-2.0", "MIT"];

/** A local model for voices, dictation, music or effects, as the next audio catalog lists it. */
export const audioModelManifest = z
  .strictObject({
    version,
    id: text,
    name: text,
    does: z.enum(["tts", "stt", "music", "effects"]),
    /** Who runs it. */
    adapter: text,
    /** Whether it is one of ALM's own picks. */
    recommended: z.boolean(),
    /** What the program that runs it is under. */
    codeLicense: license,
    /** What the model itself is under, which is often something else. */
    weightLicense: license,
    /** What a sound that it made may be used for. */
    outputRights: z.enum(["cleared", "temp", "unknown", "blocked"]),
    files: z.array(z.strictObject({ path: text, url: text, bytes: whole, sha256: text.check(z.regex(/^[0-9a-f]{64}$/)) })).check(z.minLength(1)),
  })
  .check(
    z.refine(
      ({ recommended, codeLicense, weightLicense, outputRights }) => !recommended || (CLEAN.includes(codeLicense.spdx) && CLEAN.includes(weightLicense.spdx) && outputRights === "cleared"),
      "ALM recommends only a model whose code and weights are Apache-2.0 or MIT, and whose sounds are cleared.",
    ),
  );
export type AudioModelManifest = z.infer<typeof audioModelManifest>;
