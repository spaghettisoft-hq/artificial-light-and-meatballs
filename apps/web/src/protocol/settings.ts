import * as z from "zod/mini";

/** The ones every studio starts with, in the order they sit at the table. */
export const VENDORS = ["anthropic", "openai", "google"] as const;
/** Who writes, by the name that settings and drafts have for them. `protocol/providers.ts` knows who that is. It may be somebody that only a newer release has. */
export type Vendor = string;
const vendor = z.string().check(z.minLength(1));

/** The steps of the first run, in order. */
export const ONBOARDING_STEPS = ["picture", "change", "writer", "iterate", "shoot"] as const;
export type OnboardingStep = (typeof ONBOARDING_STEPS)[number];
/** Where they are in it. What they made is in the film, and `onboarding/flow.ts` compares the two. */
export const onboarding = z.object({
  version: z.literal(1),
  status: z.enum(["open", "skipped", "done"]),
  at: z.enum(ONBOARDING_STEPS),
  /** Written down before the film is made, so the film may not be there. */
  projectId: z.string().check(z.minLength(1)),
  /** The steps that need an account and were passed over. */
  passed: z.array(z.enum(["writer", "shoot"])),
});
export type Onboarding = z.infer<typeof onboarding>;

/** Which versions the desktop app offers to install. */
export const UPDATE_CHANNELS = ["stable", "nightly"] as const;
export type UpdateChannel = (typeof UPDATE_CHANNELS)[number];

/**
 * What the director set once, for every film. It is no entity, so an older release that has never heard of it
 * still syncs. What this page can't read counts as never set.
 */
export const settings = z.object({
  /** One to three. */
  writers: z.catch(z.array(vendor).check(z.minLength(1)), [...VENDORS]),
  editor: z.catch(vendor, "anthropic"),
  /** Who draws, by the id in the registry. */
  imagesBy: z.catch(z.string().check(z.minLength(1)), "codex"),
  /** 1 to 4. */
  drawingsAtOnce: z.catch(z.number().check(z.gte(1), z.lte(4)), 4),
  /** `own`, or a provider's id. */
  roughVoices: z.catch(z.string().check(z.minLength(1)), "own"),
  /** One of `TALK_KEYS`. */
  talkKey: z.catch(z.string(), "alt"),
  /** From the idea to the storyboard without asking. */
  goAllTheWay: z.catch(z.boolean(), false),
  /** Null until the first run begins. */
  onboarding: z.catch(z.nullable(onboarding), null),
  /** The app reads it from its own server, and no page ever tells it. */
  updateChannel: z.catch(z.enum(UPDATE_CHANNELS), "stable"),
});
export type Settings = z.infer<typeof settings>;

/** What a job started with. One from a studio before Settings has none, and goes by the defaults. */
export const settingsIn = (input: Readonly<Record<string, unknown>>): Settings => settings.safeParse(input.settings ?? {}).data ?? settings.parse({});

/** How a model did when the worker last used it or looked at it. */
export const modelStanding = z.object({
  vendor,
  model: z.string(),
  state: z.enum(["ready", "limit", "signIn", "broken"]),
  until: z.nullish(z.string()),
});
export type ModelStanding = z.infer<typeof modelStanding>;

export const allowance = z.object({
  windows: z.array(z.object({ usedPercent: z.number(), resetsAt: z.nullish(z.string()), minutes: z.nullish(z.number()) })),
  /** Drawings wait once this much is used, by anybody. */
  drawUntil: z.number(),
});
export type Allowance = z.infer<typeof allowance>;

export const settingsResponse = z.object({
  settings,
  models: z.catch(z.array(modelStanding), []),
  chatgpt: z.catch(z.nullable(allowance), null),
  /** What is used of each subscription, by the provider's id. */
  allowances: z.catch(z.record(z.string(), allowance), {}),
});
export type SettingsResponse = z.infer<typeof settingsResponse>;

/** What a provider that is paid by use may spend in a month. Amounts are hundredths of `unit`. */
export const providerCap = z.object({
  provider: z.string(),
  unit: z.enum(["credits", "usd"]),
  /** "2026-12", in UTC. */
  month: z.string(),
  /** Null until the director sets one. Then nothing may be spent. */
  capHundredths: z.nullable(z.number()),
  spentHundredths: z.number(),
  reservedHundredths: z.number(),
  remainingHundredths: z.number(),
});
export type ProviderCap = z.infer<typeof providerCap>;
export const providerCaps = z.object({ caps: z.array(providerCap) });

/** Which API keys are there. What they are never leaves the studio. */
export const secretsStatus = z.object({ storage: z.enum(["keychain", "file"]), connected: z.record(z.string(), z.boolean()) });
export type SecretsStatus = z.infer<typeof secretsStatus>;
