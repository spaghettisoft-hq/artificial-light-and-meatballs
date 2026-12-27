import * as z from "zod/mini";
import type { Standing } from "../agents/standing.ts";
import type { Ask, Asking, Model } from "../agents/types.ts";
import type { Call, Meter } from "./meter.ts";
import type { Made, Order, Provider } from "./provider.ts";

export type { Standing };

const CAPABILITIES = ["text", "json", "tools", "images", "draw", "video", "tts", "stt"] as const;
/** `images` is looking at pictures, and `draw` is making them. */
export type Capability = (typeof CAPABILITIES)[number];

/** What a provider counts in. Amounts in two units are never added up. */
const billingUnit = z.enum(["none", "credits", "usd"]);
export type BillingUnit = z.infer<typeof billingUnit>;

const rate = z.number().check(z.positive());
/** In dollars for a million tokens. `cached` is what came out of a cache, and `written` what was put in one. */
const rates = { input: rate, cached: z.optional(rate), written: z.optional(rate), output: rate };
/** Rounded up it is never too little, so a model that costs more for a long question has both prices. */
const prices = z.strictObject({ ...rates, long: z.optional(z.strictObject({ from: z.int().check(z.positive()), ...rates })) });

const name = z.string().check(z.regex(/^[a-z][a-z0-9]*(-[a-z0-9]+)*$/));
const words = z.string().check(z.regex(/^\S(.*\S)?$/));

const providerEntry = z
  .strictObject({
    /** As it is spelled in recipes and approvals. */
    id: name,
    label: words,
    category: z.enum(["llm", "media", "voice"]),
    /** The module in `src/providers/adapters` that speaks to it. Several entries can share one. */
    adapter: name,
    auth: z.strictObject({
      kind: z.enum(["cli", "apiKey", "inAppLogin", "none"]),
      /** Where the key is in the keychain. */
      slot: z.optional(name),
      helpUrl: z.optional(z.string().check(z.regex(/^https:\/\//), z.url())),
    }),
    capabilities: z.array(z.enum(CAPABILITIES)).check(z.minLength(1)),
    /** `loopback` never leaves this machine. */
    locality: z.enum(["outside", "loopback"]),
    /** `metered` costs something with every use. `quoted` names its price first, so the director can approve it. */
    billing: z.strictObject({
      kind: z.enum(["free", "subscription", "metered", "quoted"]),
      unit: billingUnit,
      /** What each model costs, for one that is `metered`. A model that isn't here is never asked, because nobody could say what to set aside. */
      prices: z.optional(z.record(words, prices)),
    }),
    limits: z.strictObject({ concurrent: z.int().check(z.positive()) }),
    /** `dialect` is what the adapter has to do differently for this one. */
    http: z.optional(z.strictObject({ baseUrl: z.url(), dialect: z.optional(z.record(z.string(), z.unknown())) })),
    /** What each part is played by until somebody chooses. */
    models: z.optional(z.partialRecord(z.enum(["writer", "editor", "fast", "draw", "video", "voice"]), words)),
    /** False while a release can't use it yet. */
    enabledByDefault: z.boolean(),
  })
  .check((ctx) => {
    for (const message of problemsOf(ctx.value)) ctx.issues.push({ code: "custom", message, input: ctx.value });
  });
export type ProviderEntry = z.infer<typeof providerEntry>;

/** `providers/registry.json`. */
export const RegistrySchema = z
  .strictObject({ adapters: z.array(name), providers: z.array(providerEntry) })
  .check((ctx) => {
    const { adapters, providers } = ctx.value;
    const problems = [
      ...twice(adapters).map((one) => `The adapter ${one} is there twice.`),
      ...twice(providers.map(({ id }) => id)).map((one) => `The provider ${one} is there twice.`),
      ...twice(providers.flatMap(({ auth }) => auth.slot ?? [])).map((one) => `Two providers keep their key in ${one}.`),
      ...providers.filter(({ adapter }) => !adapters.includes(adapter)).map(({ id, adapter }) => `${id} has the adapter ${adapter}, which isn't in the list.`),
    ];
    for (const message of problems) ctx.issues.push({ code: "custom", message, input: ctx.value });
  });
export type Registry = z.infer<typeof RegistrySchema>;

const twice = (all: readonly string[]): string[] => [...new Set(all.filter((one, index) => all.indexOf(one) !== index))];

export const LOOPBACK: ReadonlySet<string> = new Set(["127.0.0.1", "[::1]", "localhost"]);
const FILES: readonly Capability[] = ["draw", "video", "tts", "stt"];

function* problemsOf({ category, auth, capabilities, locality, billing, http, models }: z.infer<typeof providerEntry>): Generator<string> {
  const can = (...any: Capability[]): boolean => any.some((one) => capabilities.includes(one));
  if (twice(capabilities).length > 0) yield "A capability is there twice.";
  if (can("json", "tools", "images") && !can("text")) yield "json, tools and images are ways to ask for text, so it needs text too.";
  if (category === "llm" && !can("text")) yield "An llm has to do text.";
  if (category === "media" && !can("draw", "video")) yield "A media provider has to draw or make video.";
  if (category === "voice" && !can("tts", "stt")) yield "A voice provider has to do tts or stt.";
  if ((models?.writer || models?.editor || models?.fast) && !can("text")) yield "It has a model to write with and doesn't do text.";
  if (models?.draw && !can("draw")) yield "It has a model to draw with and doesn't draw.";
  if (models?.video && !can("video")) yield "It has a model for video and makes none.";
  if (models?.voice && !can("tts")) yield "It has a model for voices and has none.";

  const isPaid = billing.kind === "metered" || billing.kind === "quoted";
  if (isPaid === (billing.unit === "none")) yield `Something ${billing.kind} can't be counted in ${billing.unit}.`;
  // Nobody can approve a price they never saw.
  if (billing.kind === "metered" && can(...FILES)) yield "Pictures, video and sound that cost money have to be quoted.";

  if ((billing.kind === "metered") !== (billing.prices !== undefined)) yield "Something metered needs prices, and nothing else has any.";
  const priced = Object.keys(billing.prices ?? {});
  if (billing.kind === "metered" && Object.values(models ?? {}).some((model) => !priced.includes(model))) yield "It has a model without a price.";
  if (billing.prices && billing.unit !== "usd") yield "Prices are in dollars.";

  if ((auth.kind === "apiKey") !== (auth.slot !== undefined)) yield "An API key needs a slot, and nothing else has one.";
  if (auth.kind === "apiKey" && !http) yield "An API key needs an address in http.";
  if (auth.kind === "cli" && http) yield "A command line tool has no address in http.";

  // An address that can't be read is a problem of its own by now.
  const url = http && URL.parse(http.baseUrl);
  if (url && (url.username || url.password || url.search || url.hash || http?.baseUrl.endsWith("/"))) yield "baseUrl can't have a sign-in, a query or a slash at its end.";
  const isHere = url ? LOOPBACK.has(url.hostname) : false;
  if (locality === "loopback" && !isHere) yield "Only an address on this machine is loopback.";
  if (locality === "loopback" && url && url.protocol !== "http:" && url.protocol !== "https:") yield "An address on this machine needs http or https.";
  if (locality === "loopback" && isPaid) yield "Nothing on this machine costs money.";
  if (locality === "outside" && isHere) yield "An address on this machine isn't outside.";
  if (locality === "outside" && url && url.protocol !== "https:") yield "Anything outside needs https.";
}

/** `call` says which call of a job this is. Whoever is paid by use is never asked without it. */
export type Limits = { folder: string; signal: AbortSignal; call?: Call };
/** A question for a model of this provider. It is `Ask` without the vendor, because the adapter knows who it is. */
export type ModelAsk = Omit<Ask, "model"> & { model: Pick<Model, "model" | "effort"> };

/** What a conversation starts with. `tools` is the address of ALM's tools, as in `Ask`. */
export type SessionStart = Pick<ModelAsk, "model" | "role" | "tools"> & { folder: string };

/** Somebody who is asked again and again, and remembers what was said before. */
export type Session = {
  readonly isOpen: boolean;
  /** Nobody waits for an answer. */
  readonly isIdle: boolean;
  /** How many answers it gave. */
  readonly answers: number;
  /** An older question about the same thing is dropped and throws `Overtaken`. One whose `signal` aborts throws its reason. */
  ask: (about: string, prompt: string, signal?: AbortSignal, more?: Asking) => Promise<string>;
  close: () => Promise<void>;
};

/** Somebody who writes. */
export type ModelRunner = {
  /** What a question can bring along besides words. */
  accepts: readonly Extract<Capability, "json" | "tools" | "images">[];
  /** Answers with the final text, and throws `AgentError`. */
  run: (ask: ModelAsk, limits: Limits) => Promise<string>;
  /** For somebody who can stay open between two questions, which is quicker. `agents/session.ts` does without it. */
  openSession?: (start: SessionStart) => Session;
  /** The models that are there, for somebody on this machine. The registry can't know what the director installed. */
  installed?: (signal: AbortSignal) => Promise<string[]>;
};

/** Somebody who makes pictures and clips, at a price that is known first. Amounts are hundredths of the adapter's `unit`, whatever the field is called. */
export type MediaProvider = Provider & { makes: readonly Extract<Capability, "draw" | "video">[] };

export type VoiceProvider = {
  /** Says a line, at a price that is known first. It can be the same `Provider` that makes pictures. */
  speech?: Provider;
  /** Writes down what is said in a file, for nothing. There is no way to quote it yet, so nobody who costs money can have it. */
  transcribe?: (path: string, limits: Limits) => Promise<string>;
};

/** What the director does, or waits for, to connect a provider. */
export type ConnectStep =
  | { kind: "openUrl"; url: string; says: string }
  | { kind: "enterKey"; slot: string; helpUrl?: string }
  | { kind: "wait"; says: string }
  | { kind: "done"; standing: Standing };

/** What to draw. `images` are pictures on this disk that go along, and the words know them by their place here. */
export type Drawing = { prompt: string; images: readonly string[]; /** Such as "16:9", with or without words behind it. */ aspect: string };

/** `until` is how many percent of a subscription may be used up, by anybody, before a drawing waits. */
export type DrawLimits = Limits & { until: number };

/** Everything ALM can do with one provider. It has the parts that its entry's `capabilities` name, and no others. */
export type Adapter = {
  /** The id of its entry. */
  id: string;
  unit: BillingUnit;
  /** Says whether it can be used now. Free, always. It only throws when `signal` stopped it. A command line tool runs in `folder`, or in one of its own. */
  probe: (signal: AbortSignal, folder?: string) => Promise<Standing>;
  connect?: (signal: AbortSignal) => AsyncIterable<ConnectStep>;
  models?: ModelRunner;
  /** Draws for nothing, on a subscription or on this machine. A drawing that costs something goes through `media`. */
  draw?: (order: Order, limits: DrawLimits) => Promise<Made>;
  media?: MediaProvider;
  voice?: VoiceProvider;
};

/** What an adapter gets from outside. */
export type Access = {
  secret?: string;
  /** Who is asked before something metered is called. Without one it is never called. */
  meter?: Meter;
  /** The program to start, when it isn't the usual name on the `PATH`. */
  command?: string;
};
/** The default export of a module in `src/providers/adapters`, which `ADAPTERS` in `registry.ts` lists. */
export type MakeAdapter = (entry: ProviderEntry, access: Access) => Adapter;
