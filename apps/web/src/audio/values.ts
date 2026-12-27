import { type Controls, type ControlValue, REFERENCE, whatIsWrongWithValues } from "../../../../engines/audio/manifest.ts";
import type { VoiceDirection } from "../protocol";

/** What he set about a model. What he never touched isn't in it, and the model does that its own way. */
export type Setting = {
  values: Readonly<Record<string, ControlValue>>;
  /** He said that whoever is in the recording agreed. It is about that one recording, so another one asks again. */
  hasConsent: boolean;
};
export const NOTHING_SET: Setting = { values: {}, hasConsent: false };

export function setValue({ values, hasConsent }: Setting, name: string, value: ControlValue | undefined): Setting {
  const { [name]: _old, ...rest } = values;
  return { values: value === undefined ? rest : { ...rest, [name]: value }, hasConsent: name === REFERENCE ? false : hasConsent };
}

/** Another model has other controls. What this one can be set to as well stays. */
export function keepFor(setting: Setting, controls: Controls): Setting {
  const known = Object.entries(setting.values).filter(([name, value]) => whatIsWrongWithValues(controls, { [name]: value }) === undefined);
  return { values: Object.fromEntries(known), hasConsent: setting.hasConsent && known.some(([name]) => name === REFERENCE) };
}

/** Why it can't be asked for yet, or nothing. */
export function whatIsMissing({ values, hasConsent }: Setting, controls: Controls): string | undefined {
  if (values[REFERENCE] !== undefined && !hasConsent) return "Say first that the person in the recording agreed.";
  return whatIsWrongWithValues(controls, values);
}

type ForModel = { controls?: Record<string, string | number | boolean | string[]>; consentVerified?: true };

const plain = (values: Setting["values"]): NonNullable<ForModel["controls"]> => Object.fromEntries(Object.entries(values).map(([name, value]) => [name, typeof value === "object" ? [...value] : value]));

/** As an `audio` job takes it. */
export function forModel({ values, hasConsent }: Setting): ForModel {
  return { ...(Object.keys(values).length > 0 && { controls: plain(values) }), ...(values[REFERENCE] !== undefined && hasConsent && { consentVerified: true }) };
}

/** What a line can always say about itself. Anything else that one model has goes along under `controls`. */
const OF_A_LINE = ["emotion", "stylePrompt", "referenceAudio", "seed", "durationTarget", "tags"];

/** As a `voice` job takes it. */
export function forLine({ values, hasConsent }: Setting): VoiceDirection {
  const all = Object.entries(plain(values));
  const own = Object.fromEntries(all.filter(([name]) => OF_A_LINE.includes(name))) as VoiceDirection;
  const rest = Object.fromEntries(all.filter(([name]) => !OF_A_LINE.includes(name)));
  return { ...own, ...(Object.keys(rest).length > 0 && { controls: rest }), ...(values[REFERENCE] !== undefined && hasConsent && { consentVerified: true }) };
}
