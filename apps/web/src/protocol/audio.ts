// Sound on this computer, as docs/protocol.md has it: what is asked of the models, what comes of it, and what each says about itself.
// `crates/core/src/audio.rs` has the same shapes, and `fixtures/engine` holds both to them.
import * as z from "zod/mini";
import { AUDIO_TASKS, type Controls, hasWords, isTier, lengthOf, mayRecommend, REFERENCE, RUNTIMES, whatIsWrongWithControls } from "../../../../engines/audio/manifest.ts";

const text = z.string();
const uuid = z.guid();
const whole = z.int().check(z.nonnegative());
const maybe = z.optional;
const upTo = (most: number) => z.refine<string>((words) => lengthOf(words) <= most, `That has up to ${most} characters.`);
/** Something to read, counted the way the server does. */
const words = (most: number) => text.check(z.refine(hasWords, "It needs words."), upTo(most));

/** What is set about a model, by the names in its `controls`. Which of them it has is the worker's to say, because only that has the model. */
const controlValue = z.union([text.check(upTo(4000)), z.number(), z.boolean(), z.array(text.check(upTo(200))).check(z.maxLength(64))]);
const controlValues = z
  .record(text.check(z.regex(/^[a-z][A-Za-z0-9]{0,39}$/)), controlValue)
  .check(z.refine((all) => Object.keys(all).length <= 24, "A model has up to 24 controls."), z.refine(({ referenceAudio }) => referenceAudio === undefined || uuid.safeParse(referenceAudio).success, "`referenceAudio` is a file in ALM."));
const YES_FIRST = "A voice is copied only with `consentVerified: true`, once the person in the recording has agreed.";
/** Whether somebody's voice is to be copied without a word about their yes. */
const hasYes = ({ controls, consentVerified }: { controls?: Record<string, unknown> | undefined; consentVerified?: boolean | undefined }): boolean => controls?.referenceAudio === undefined || consentVerified === true;

/** How to say a line, beside the voice and its speed. A model that can't do some of it says the line without that. */
export const voiceDirection = {
  emotion: maybe(words(200)),
  /** In plain words, such as "whispering, out of breath". */
  stylePrompt: maybe(words(1000)),
  /** A recording in ALM whose voice is copied. Refused without `consentVerified: true`. */
  referenceAudio: maybe(uuid),
  consentVerified: maybe(z.boolean()),
  seed: maybe(whole.check(z.lte(4_294_967_295))),
  /** In seconds. */
  durationTarget: maybe(z.number().check(z.gt(0), z.lte(600))),
  tags: maybe(z.array(words(200)).check(z.maxLength(16))),
  /** What else the model can be told, by the names in its catalog entry. The recording to copy has its own place above and is never in here. */
  controls: maybe(controlValues.check(z.refine((all) => !Object.hasOwn(all, REFERENCE), "The recording that a line copies is its own `referenceAudio`, and never one of its `controls`."))),
};
export type VoiceDirection = z.infer<z.ZodMiniObject<typeof voiceDirection>>;

const prompt = text.check(z.refine((said) => hasWords(said) && lengthOf(said) <= 2000, "Say what to make in 1 to 2000 characters."));
const byModel = {
  /** A model of the catalog. Without one it is the one that is chosen for this. */
  modelId: maybe(text.check(z.regex(/^[a-z0-9]+(?:[.-][a-z0-9]+)*$/), z.maxLength(80))),
  controls: maybe(controlValues),
  consentVerified: maybe(z.boolean()),
};
/** How much faster music plays. More than this is heard. */
export const TEMPOS = [0.96, 1.04] as const;

/** One piece of work for the models and the tools for sound on this computer. All of it is free. */
export const audioInput = z.discriminatedUnion("does", [
  z.strictObject({ does: z.enum(["sfx_text", "music"]), prompt, ...byModel }).check(z.refine(hasYes, YES_FIRST)),
  z.strictObject({ does: z.literal("sfx_video"), videoAssetId: uuid, prompt: maybe(prompt), ...byModel }).check(z.refine(hasYes, YES_FIRST)),
  /** A video of a real person takes `consentVerified: true` too. */
  z.strictObject({ does: z.literal("lipsync"), videoAssetId: uuid, audioAssetId: uuid, ...byModel }).check(z.refine(hasYes, YES_FIRST)),
  /** Finds the beats in any music. */
  z.strictObject({ does: z.literal("beats"), assetId: uuid }),
  /** Makes a copy that plays a little faster or slower at the same pitch. */
  z.strictObject({ does: z.literal("tempo"), assetId: uuid, tempo: z.number().check(z.gte(TEMPOS[0]), z.lte(TEMPOS[1])) }),
]);
export type AudioInput = z.infer<typeof audioInput>;

const sha256 = text.check(z.regex(/^[0-9a-f]{64}$/));
const outputRights = z.enum(["cleared", "temp", "unknown"]);
/** Which model made a sound or a clip, so that anybody can tell later and make the same again. */
export const provenance = z.strictObject({
  modelId: text.check(z.minLength(1)),
  /** One checksum over the version and every file of the model. */
  modelHash: sha256,
  adapter: text.check(z.minLength(1)),
  seed: maybe(whole),
  rights: outputRights,
  durationMs: whole,
});
export type Provenance = z.infer<typeof provenance>;

/** What an `audio` job answers with: the file that it made, or the beats that it found. */
export const audioResult = z.union([
  z.strictObject({ assetId: uuid, provenance: maybe(provenance) }),
  z.strictObject({
    /** 0 without a beat. */
    bpm: z.number().check(z.gte(0), z.lte(400)),
    /** From the start of the file, in order. */
    beatsSec: z.array(z.number().check(z.gte(0))).check(z.maxLength(20_000), z.refine((all) => all.every((at, index) => index === 0 || at > (all[index - 1] ?? 0)), "The beats are in order.")),
    /** From 0 to 1. */
    confidence: z.number().check(z.gte(0), z.lte(1)),
  }),
]);
export type AudioResult = z.infer<typeof audioResult>;

const RIGHTS = ["cleared", "temp", "unknown", "blocked"] as const;
type AnyRights = (typeof RIGHTS)[number];
/** What something made from all of these may be used for: no more than the least of them. */
export const strictest = <Rights extends AnyRights>(all: readonly Rights[]): Rights | "cleared" => all.reduce<Rights | "cleared">((most, one) => (RIGHTS.indexOf(one) > RIGHTS.indexOf(most) ? one : most), "cleared");

const license = z.strictObject({ /** By its SPDX name, such as `Apache-2.0`. */ spdx: text, url: text });
const modelControls = z.custom<Controls>((controls) => whatIsWrongWithControls(controls) === undefined, "ALM can't draw these controls.");

/** A local model for voices, dictation, music, sounds or lips, as `engines/tools/catalog.json` lists it for one system. */
export const audioModelManifest = z
  .strictObject({
    version: z.literal(1),
    id: text,
    name: text,
    does: z.enum(AUDIO_TASKS),
    /** Who runs it. */
    adapter: text,
    /** Whether it is one of ALM's own picks. */
    recommended: z.boolean(),
    /** What the program that runs it is under. */
    codeLicense: license,
    /** What the model itself is under, which is often something else. */
    weightLicense: license,
    /** What a sound that it made may be used for. */
    outputRights,
    /** What it runs on. `mlx`, `cuda` and `cli` take a pack that the director puts on this computer. */
    runtime: z.enum(RUNTIMES),
    /** What it needs of the computer. Any one of the tiers is enough. */
    hardware: z.strictObject({ tiers: z.array(text.check(z.refine(isTier))).check(z.minLength(1)) }),
    /** What can be set about it. The page draws these, whatever they are. */
    controls: modelControls,
    files: z.array(z.strictObject({ path: text, url: text, bytes: whole, sha256 })).check(z.minLength(1)),
  })
  .check(
    z.refine(
      (model) => !model.recommended || mayRecommend(model),
      "ALM recommends only a model whose code and weights are Apache-2.0, MIT, BSD or ISC, and whose sounds are cleared.",
    ),
  );
export type AudioModelManifest = z.infer<typeof audioModelManifest>;
