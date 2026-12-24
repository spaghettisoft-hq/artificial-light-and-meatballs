import * as z from "zod/mini";

export const VENDORS = ["anthropic", "openai", "google"] as const;
export type Vendor = (typeof VENDORS)[number];
const vendor = z.enum(VENDORS);

/**
 * What the director set once, for every film. It is no entity, so an older release that has never heard of it
 * still syncs. What this page can't read counts as never set.
 */
export const settings = z.object({
  /** One to three. */
  writers: z.catch(z.array(vendor).check(z.minLength(1)), [...VENDORS]),
  editor: z.catch(vendor, "anthropic"),
  /** 1 to 4. */
  drawingsAtOnce: z.catch(z.number().check(z.gte(1), z.lte(4)), 4),
  roughVoices: z.catch(z.enum(["own", "elevenlabs"]), "own"),
  /** One of `TALK_KEYS`. */
  talkKey: z.catch(z.string(), "alt"),
  /** From the idea to the storyboard without asking. */
  goAllTheWay: z.catch(z.boolean(), false),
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
});
export type SettingsResponse = z.infer<typeof settingsResponse>;
