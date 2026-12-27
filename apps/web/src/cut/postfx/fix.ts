import * as z from "zod/mini";
import { EFFECT_COLORS } from "../../film/effect-colors";
import { type EngineInputs, type FxNode, type FxNodeOf, type FxPin, type FxPreview, type FxStack, isFlat, MOST_FX_FRAMES, newId } from "../../protocol";
import { keepLocal, readLocal } from "../../store/local";
import { checkWgsl } from "./check-wgsl";

/*
 * What the drawer has in hand: the effects he turned on, how they stand, and which frames they are for. Nothing in here
 * knows about the screen or changes the film.
 */

/** What he can turn on. `blend` is a part of another take over this one. */
export type EffectType = Exclude<FxNode["type"], "source">;
type OneOf<T extends EffectType> = T extends EffectType ? Omit<FxNodeOf<T>, "id" | "input"> : never;
/** An effect as it stands. What it goes on is only known once all of them are put together. */
export type Setting = OneOf<EffectType>;
export type SettingOf<T extends EffectType> = Extract<Setting, { type: T }>;

/** From the first frame to the first one after it, or all of the clip. */
export type Range = readonly [from: number, to: number];
export type Draft = { settings: Setting[]; range: Range | undefined };

/** What a clip goes through, in this order, whatever he turned on first. Grain comes last, because a camera adds it to everything. */
export const ORDER = ["blend", "logoRepair", "colorSwap", "steamSoften", "sparks", "wgsl", "grade", "bloom", "vignette", "grain"] as const satisfies readonly EffectType[];

/** One that he turns as a number. Everything else about an effect has a control of its own. */
export type Knob = { key: string; label: string; min: number; max: number; step: number; says: (value: number) => string };
const percent = (value: number): string => `${Math.round(value * 100)}%`;
const knob = (key: string, label: string, max = 1, says: Knob["says"] = percent, min = 0, step = 0.01): Knob => ({ key, label, min, max, step, says });

export const EFFECTS: { readonly [T in EffectType]: { name: string; does: string; knobs: readonly Knob[]; colors?: readonly { key: string; label: string }[]; start: () => SettingOf<T> } } = {
  colorSwap: {
    name: "Color swap", does: "Gives one color another one, and keeps the light on it.",
    knobs: [knob("tolerance", "How alike"), knob("softness", "Soft edge")], colors: [{ key: "from", label: "This color" }, { key: "to", label: "Becomes" }],
    start: () => ({ type: "colorSwap", from: EFFECT_COLORS.swapped, to: EFFECT_COLORS.into, tolerance: 0.1, softness: 0.06 }),
  },
  logoRepair: {
    name: "Logo repair", does: "Puts a picture on something flat that moves, in place of what is on it.",
    knobs: [knob("shading", "Its light"), knob("blur", "Its blur"), knob("grain", "Its grain"), knob("confidence", "How sure", 1, percent, 0.1)],
    start: () => ({ type: "logoRepair", assetId: "", pins: [], shading: 1, blur: 1, grain: 1, confidence: 0.6 }),
  },
  steamSoften: {
    name: "Soft steam", does: "Turns hard steam or smoke into soft steam that drifts.",
    knobs: [knob("amount", "How much"), knob("scale", "Clouds", 1, percent, 0.02)],
    start: () => ({ type: "steamSoften", amount: 0.6, scale: 0.25, seed: 1, region: { x: 0.25, y: 0.1, w: 0.5, h: 0.6 } }),
  },
  sparks: {
    name: "Sparks", does: "Embers or magic that fly up and fall.",
    knobs: [knob("count", "How many", 600, String, 1, 1), knob("speed", "Speed", 4, (value) => `${value.toFixed(1)}×`, 0, 0.1), knob("glow", "Glow")], colors: [{ key: "color", label: "Color" }],
    start: () => ({ type: "sparks", count: 120, speed: 1, color: EFFECT_COLORS.sparks, glow: 0.5, seed: 1, region: { x: 0.2, y: 0.4, w: 0.6, h: 0.6 } }),
  },
  grade: {
    name: "Grade", does: "How bright, how hard and how colorful it is.",
    knobs: [knob("exposure", "Light", 2, (value) => `${value > 0 ? "+" : ""}${value.toFixed(2)}`, -2), knob("contrast", "Contrast", 2), knob("saturation", "Color", 2)],
    start: () => ({ type: "grade", exposure: 0, contrast: 1, saturation: 1 }),
  },
  bloom: {
    name: "Bloom", does: "Light that spreads from what is bright, with the red ring that film has.",
    knobs: [knob("amount", "How much"), knob("threshold", "From how bright"), knob("radius", "How far", 0.2), knob("halation", "Red ring")],
    start: () => ({ type: "bloom", threshold: 0.75, amount: 0.35, radius: 0.03, halation: 0.2 }),
  },
  vignette: { name: "Vignette", does: "Darker corners.", knobs: [knob("amount", "How much")], start: () => ({ type: "vignette", amount: 0.35 }) },
  grain: { name: "Grain", does: "The grain of film.", knobs: [knob("amount", "How much")], start: () => ({ type: "grain", amount: 0.25, seed: 1 }) },
  blend: { name: "Part of another take", does: "Puts a part of another take over this one. Everything around it stays as it is.", knobs: [], start: () => ({ type: "blend", over: "", mode: "normal", amount: 1, region: { x: 0.25, y: 0.25, w: 0.5, h: 0.5 } }) },
  wgsl: { name: "Your own shader", does: "A few lines of WGSL that work out each pixel. They run on the graphics card and can reach nothing else.", knobs: [], start: () => ({ type: "wgsl", ...ZOOM }) },
};

const HEAD = `@group(0) @binding(0) var source: texture_2d<f32>;
@group(0) @binding(1) var samp: sampler;
@group(0) @binding(2) var<uniform> fx: Fx;
`;
/** What a black bar along an edge needs, and a start for anything else. */
export const ZOOM = {
  source: `struct Fx { zoom: f32 }
${HEAD}
@fragment
fn main(@location(0) uv: vec2f) -> @location(0) vec4f {
  // Goes a little closer, so the bars at the edges are out of the picture.
  return textureSample(source, samp, (uv - 0.5) / fx.zoom + 0.5);
}
`,
  uniforms: { zoom: 1.12 },
};

/** The effect that a critic's words call for, to begin with. */
export function firstFor(note: string): EffectType {
  if (/\bbars?\b|\bborders?\b/i.test(note)) return "wgsl";
  if (/\b(?:logo|label|text|letters|spelling|words|brand|sign)\b/i.test(note)) return "logoRepair";
  if (/\b(?:steam|smoke|vapou?r|fog)\b/i.test(note)) return "steamSoften";
  if (/\bcolou?rs?\b|\b(?:red|blue|green|yellow|orange|purple|pink)\b/i.test(note)) return "colorSwap";
  if (/\bgrain\b/i.test(note)) return "grain";
  return "grade";
}

export const settingOf = <T extends EffectType>({ settings }: Pick<Draft, "settings">, type: T): SettingOf<T> | undefined => settings.find((one): one is SettingOf<T> => one.type === type);

/** Turns one on as it usually starts, or off. */
export function toggled(draft: Draft, type: EffectType): Draft {
  const isOn = settingOf(draft, type) !== undefined;
  const settings = isOn ? draft.settings.filter((one) => one.type !== type) : [...draft.settings, EFFECTS[type].start()];
  return { ...draft, settings: settings.sort((a, b) => ORDER.indexOf(a.type) - ORDER.indexOf(b.type)) };
}

export const turned = (draft: Draft, type: EffectType, more: Record<string, unknown>): Draft => ({ ...draft, settings: draft.settings.map((one) => (one.type === type ? ({ ...one, ...more } as Setting) : one)) });

/** All of them as one stack, each on top of the one before. */
export function stackOf({ settings }: Pick<Draft, "settings">, assetId: string, ref: FxStack["ref"]): FxStack {
  const nodes: FxNode[] = [{ id: "clip", type: "source", assetId }];
  let input = "clip";
  for (const setting of settings) {
    if (setting.type === "blend") nodes.push({ id: "other", type: "source", assetId: setting.over }, { ...setting, id: "blend", input, over: "other" });
    else nodes.push({ ...setting, id: setting.type, input } as FxNode);
    input = setting.type;
  }
  return { version: 1, ref, nodes, output: input };
}

const MOST_PINS = 32;

/** What keeps him from putting them on, in one sentence. Nothing when all of it can be done. */
export function whyNot({ settings, range }: Draft, frames: number): string | undefined {
  if (settings.length === 0) return "Turn on an effect first.";
  const [from, to] = range ?? [0, frames];
  if (from < 0 || to <= from || to > frames) return "Choose a valid frame range inside this clip.";
  if (to - from > MOST_FX_FRAMES) return `Effects go on up to ${MOST_FX_FRAMES} frames at once. Choose a part of this.`;
  for (const setting of settings) {
    if (setting.type === "blend" && !setting.over) return "Choose the take that a part of this comes from.";
    if (setting.type === "logoRepair") {
      if (!setting.assetId) return "Choose the picture that goes on.";
      if (setting.pins.length === 0) return "Show ALM where the logo is: put its four corners around it, and pin them.";
      const crossed = setting.pins.find(({ corners }) => !isFlat(corners));
      if (crossed) return `The corners in frame ${crossed.frame + 1} cross each other. Drag them so that they go around the logo.`;
      if (setting.pins.length > MOST_PINS) return `A logo has up to ${MOST_PINS} pins. Take some away.`;
      if (setting.pins.some(({ frame }) => frame < from || frame >= to)) return "A pin is on a frame without effects. Take it away, or let the effects go on until there.";
    }
    if (setting.type === "wgsl" && checkWgsl(setting.source, setting.uniforms).length > 0) return "The shader isn’t right yet. What is wrong is under it.";
  }
  return undefined;
}

/** Where a logo is between his pins, as well as anybody can say before ALM has followed it. */
export function cornersAt(pins: readonly FxPin[], frame: number): FxPin["corners"] | undefined {
  const [before, after] = [pins.findLast((pin) => pin.frame <= frame), pins.find((pin) => pin.frame >= frame)];
  if (!before || !after || before === after) return (before ?? after)?.corners;
  const share = (frame - before.frame) / (after.frame - before.frame);
  return before.corners.map(([x, y], at) => [x + ((after.corners[at]?.[0] ?? x) - x) * share, y + ((after.corners[at]?.[1] ?? y) - y) * share]) as FxPin["corners"];
}

/** Puts one down, in order, in place of any that was on that frame. */
export const withPin = (pins: readonly FxPin[], pin: FxPin): FxPin[] => [...pins.filter(({ frame }) => frame !== pin.frame), pin].sort((a, b) => a.frame - b.frame);

type Target = { assetId: string; takeId?: string | undefined; shotId?: string | undefined; cutId?: string | undefined; sectionId?: string | undefined };

/** What the worker is asked for. The number of the stack goes up each time, because one that was used never changes. */
export function orderOf(draft: Draft, target: Target, before: FxStack["ref"] | undefined, preview?: Exclude<FxPreview, "normal">): EngineInputs["postfx"] {
  const { assetId, takeId, shotId, cutId, sectionId } = target;
  return {
    stack: stackOf(draft, assetId, { id: newId(), number: (before?.number ?? 0) + 1, ...(before && { previousId: before.id }) }),
    ...(draft.range && { range: [draft.range[0], draft.range[1]] }),
    ...(preview && { preview }),
    ...(takeId && { takeId }), ...(shotId && { shotId }), ...(cutId && sectionId && { cutId, sectionId }),
  };
}

const kept = z.object({ settings: z.array(z.looseObject({ type: z.enum(ORDER) })), range: z.optional(z.tuple([z.number(), z.number()])) });
const KEY = "alm.effects.";

/** What a draft is for: this take, or this very clip of this cut. The same file in another place may show other frames of it. */
export const draftKey = ({ assetId, takeId, cutId, sectionId }: Target): string => [cutId && sectionId ? `${cutId}/${sectionId}` : (takeId ?? "file"), assetId].join("/");

/** Every turn of a knob and every letter of a shader is on this device at once, so closing the drawer or the app loses none of it. */
export function keepDraft(key: string, draft: Draft | null): void {
  keepLocal(KEY + key, draft && JSON.stringify(draft));
}

export function readDraft(key: string): Draft | undefined {
  try {
    const read = kept.safeParse(JSON.parse(readLocal(KEY + key) ?? "null")).data;
    if (!read) return undefined;
    // One of an older release may lack something. It starts as usual then, and keeps what still fits.
    const settings = read.settings.map((one) => ({ ...EFFECTS[one.type].start(), ...one }) as Setting);
    return { settings, range: read.range };
  } catch {
    return undefined;
  }
}
