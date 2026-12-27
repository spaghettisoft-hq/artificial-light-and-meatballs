/*
 * What a local audio model says about itself, in plain TypeScript without a library. The page draws its controls by it, the worker
 * holds a job to it, and `crates/core/src/engine.rs` has the same rules for the server. `fixtures/engine` holds both sides to them.
 */

/** What a model can be for. `tts` speaks, `stt` listens, and `align` says when each word of a line is said. */
export const AUDIO_TASKS = ["tts", "stt", "sfx_text", "sfx_video", "music", "lipsync", "align"] as const;
export type AudioTask = (typeof AUDIO_TASKS)[number];

/** What a model runs on. ALM brings the first three along. The others take a pack that the director puts there. See `packs.ts`. */
export const RUNTIMES = ["onnx", "ggml", "os", "mlx", "cuda", "cli"] as const;
export type Runtime = (typeof RUNTIMES)[number];

/** Free to use in a commercial, by their SPDX names. ALM picks nothing by itself whose code or weights are under anything else. */
export const CLEAN_LICENSES: readonly string[] = ["Apache-2.0", "MIT", "BSD-3-Clause", "BSD-2-Clause", "ISC"];

export type License = { spdx: string; url: string };
type Terms = { codeLicense: License; weightLicense: License; outputRights?: string | undefined };

/** Whether ALM may recommend it: its code, its weights and its sounds are each free to use in a commercial. */
export const mayRecommend = ({ codeLicense, weightLicense, outputRights }: Terms): boolean =>
  CLEAN_LICENSES.includes(codeLicense.spdx) && CLEAN_LICENSES.includes(weightLicense.spdx) && outputRights === "cleared";

// ---------------------------------------------------------------------------------------------
// The computer
// ---------------------------------------------------------------------------------------------

/** What a model needs of the computer: any one of these is enough. `cpu` is every computer. */
export type Hardware = { tiers: readonly string[] };
/** What this computer is. A number that nobody could find out is missing. */
export type Machine = { isApple: boolean; ramGb?: number | undefined; vramGb?: number | undefined };

const TIER = /^(?:cpu|(apple-silicon|gpu-vram)-([1-9]\d{0,2})gb)$/;
export const isTier = (tier: string): boolean => TIER.test(tier);

/**
 * How much of this computer a model makes use of, in gigabytes, or nothing when it doesn't fit. One for any computer counts 0, so a
 * larger one goes first wherever it fits.
 */
export function fitOf({ tiers }: Hardware, { isApple, ramGb = 0, vramGb = 0 }: Machine): number | undefined {
  const fits = tiers.flatMap((tier) => {
    const [found, chip, size] = TIER.exec(tier) ?? [];
    if (!found) return [];
    if (!chip) return [0];
    const has = chip === "gpu-vram" ? vramGb : isApple ? ramGb : 0;
    return has >= Number(size) ? [Number(size)] : [];
  });
  return fits.length > 0 ? Math.max(...fits) : undefined;
}

// ---------------------------------------------------------------------------------------------
// Controls
// ---------------------------------------------------------------------------------------------

/** One thing to set about a model, as a small part of JSON Schema. The page needs nothing else to draw it. */
export type Control = { title: string; description?: string } & (
  | { type: "string"; enum?: readonly string[]; /** `multiline` for a longer text. `asset` is a file in ALM, and only `referenceAudio` is one. */ format?: "multiline" | "asset"; maxLength?: number; default?: string }
  | { type: "number" | "integer"; minimum?: number; maximum?: number; multipleOf?: number; default?: number }
  | { type: "boolean"; default?: boolean }
  | { type: "array"; items: { type: "string"; enum?: readonly string[]; maxLength?: number }; maxItems?: number; default?: readonly string[] }
);
export type Controls = Readonly<Record<string, Control>>;
export type ControlValue = string | number | boolean | readonly string[];
export type ControlValues = Readonly<Record<string, ControlValue>>;

/** The voice to copy. Nothing goes to a model under this name without the yes of whoever is heard in it. */
export const REFERENCE = "referenceAudio";
/** These say who does the work or what it costs, and a job of the ALM Engine that has one of them is refused. */
const TAKEN_NAMES = ["provider", "vendor", "engine", "recipe", "settings", "costCenticredits", "consentVerified"];
const MOST_CONTROLS = 24;
const MOST_CHOICES = 64;
const LONGEST_TEXT = 4_000;
const LONGEST_WORDS = 200;
const FIELDS: Readonly<Record<string, readonly string[]>> = {
  string: ["enum", "format", "maxLength"],
  number: ["minimum", "maximum", "multipleOf"],
  integer: ["minimum", "maximum", "multipleOf"],
  boolean: [],
  array: ["items", "maxItems"],
};

/** What is wrong with a model's controls, or nothing. It takes whatever a file says. */
export function whatIsWrongWithControls(controls: unknown): string | undefined {
  if (!isRecord(controls)) return "Controls are an object with a name for each.";
  const all = Object.entries(controls);
  if (all.length > MOST_CONTROLS) return `A model has up to ${MOST_CONTROLS} controls.`;
  for (const [name, control] of all) {
    const problem = whatIsWrongWith(name, control);
    if (problem) return `${name}: ${problem}`;
  }
  return undefined;
}

function whatIsWrongWith(name: string, control: unknown): string | undefined {
  if (!/^[a-z][A-Za-z0-9]{0,39}$/.test(name) || TAKEN_NAMES.includes(name)) return "A control needs a name of its own, such as stylePrompt.";
  if (!isRecord(control)) return "A control is an object.";
  const { type, title, description, format, minimum, maximum, multipleOf, maxLength, maxItems, items } = control;
  const own = typeof type === "string" ? FIELDS[type] : undefined;
  if (!own) return "Its type is string, number, integer, boolean or array.";
  const odd = Object.keys(control).find((key) => !["type", "title", "description", "default", ...own].includes(key));
  if (odd) return `ALM doesn't know ${odd} on a control of that type.`;
  if (!isWords(title) || (description !== undefined && !isWords(description))) return "It needs a title, and words in it.";
  if (!isChoices(control.enum)) return "Its choices are different words.";
  if (format !== undefined && format !== "multiline" && format !== "asset") return "Its format is multiline or asset.";
  if ((format === "asset") !== (name === REFERENCE)) return `Only ${REFERENCE} is a file, and it always is one.`;
  if (![minimum, maximum].every((one) => one === undefined || isNumber(one, type))) return "Its limits are numbers.";
  if (isNumber(minimum, type) && isNumber(maximum, type) && minimum >= maximum) return "Its minimum is below its maximum.";
  if (multipleOf !== undefined && !(isNumber(multipleOf, type) && multipleOf > 0)) return "Its step is more than nothing.";
  if (!isCount(maxLength, LONGEST_TEXT) || !isCount(maxItems, MOST_CHOICES)) return "It is too long.";
  if (type === "array") {
    if (!isRecord(items) || items.type !== "string" || !isChoices(items.enum) || !isCount(items.maxLength, LONGEST_WORDS)) return "What is in its list are words.";
    if (Object.keys(items).some((key) => !["type", "enum", "maxLength"].includes(key))) return "What is in its list are words.";
  }
  if (control.default === undefined) return undefined;
  return name === REFERENCE || whatIsWrongWithValue(control as Control, control.default) ? "What it starts with has to be one of the things it can be." : undefined;
}

/** What is wrong with what somebody set, or nothing. A control that isn't there was never set. */
export function whatIsWrongWithValues(controls: Controls, values: Readonly<Record<string, unknown>>): string | undefined {
  for (const [name, value] of Object.entries(values)) {
    const control = Object.hasOwn(controls, name) ? controls[name] : undefined;
    if (!control) return `This model has no control called ${name}.`;
    const problem = whatIsWrongWithValue(control, value);
    if (problem) return `${control.title}: ${problem}`;
  }
  return undefined;
}

/** Rounding a decimal step leaves a trace that nobody meant. */
const NEARLY = 1e-6;

function whatIsWrongWithValue(control: Control, value: unknown): string | undefined {
  switch (control.type) {
    case "boolean":
      return typeof value === "boolean" ? undefined : "It is on or off.";
    case "string": {
      if (typeof value !== "string" || !hasWords(value)) return "It needs words.";
      if (control.enum && !control.enum.includes(value)) return `It is one of ${control.enum.join(", ")}.`;
      return lengthOf(value) > (control.maxLength ?? LONGEST_TEXT) ? "That is too long." : undefined;
    }
    case "array": {
      const { items, maxItems = MOST_CHOICES } = control;
      if (!Array.isArray(value) || value.length > maxItems) return `It is a list of up to ${maxItems}.`;
      const isFine = (one: unknown): boolean => typeof one === "string" && hasWords(one) && lengthOf(one) <= (items.maxLength ?? LONGEST_WORDS) && (items.enum?.includes(one) ?? true);
      return value.every(isFine) ? undefined : "Something in the list isn't one of its choices.";
    }
    default: {
      if (!isNumber(value, control.type)) return "It is a number.";
      const { minimum = -Infinity, maximum = Infinity, multipleOf } = control;
      if (value < minimum || value > maximum) return `It goes from ${minimum} to ${maximum}.`;
      const steps = multipleOf ? value / multipleOf : 0;
      return Math.abs(steps - Math.round(steps)) > NEARLY ? `It goes in steps of ${multipleOf}.` : undefined;
    }
  }
}

/** Whether anything in it can be read. What counts as white space is what Unicode says, as on the server, and not what `trim` does. */
export const hasWords = (text: string): boolean => /\P{White_Space}/u.test(text);
/** How long a text is by its characters, as the server counts them. */
export const lengthOf = (text: string): number => [...text].length;
const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const isWords = (value: unknown): value is string => typeof value === "string" && hasWords(value) && lengthOf(value) <= LONGEST_WORDS;
const isNumber = (value: unknown, type: unknown): value is number => typeof value === "number" && Number.isFinite(value) && (type !== "integer" || Number.isSafeInteger(value));
const isCount = (value: unknown, most: number): boolean => value === undefined || (Number.isInteger(value) && Number(value) >= 1 && Number(value) <= most);
const isChoices = (value: unknown): boolean =>
  value === undefined || (Array.isArray(value) && value.length > 0 && value.length <= MOST_CHOICES && value.every(isWords) && new Set(value).size === value.length);
