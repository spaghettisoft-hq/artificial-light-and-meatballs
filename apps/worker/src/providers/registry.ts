import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { inspect } from "node:util";
import registry from "../../../../providers/registry.json" with { type: "json" };
import { JobError } from "../job.ts";
import { heldTo } from "./local.ts";
import { NotSent, type Order, type Provider } from "./provider.ts";
import { type Access, type Adapter, type Capability, type MakeAdapter, type ModelAsk, type ProviderEntry, RegistrySchema } from "./types.ts";
import { withKey } from "./with-key.ts";

/**
 * Everybody ALM can work with, from `providers/registry.json`. One more is an entry there and, if it speaks a
 * language of its own, a module in `adapters` and its line in `ADAPTERS`. Nothing else changes.
 *
 * An id here is not always a `Vendor`. The vendor `anthropic` is the subscription, which is `claude` here. The provider
 * `anthropic` is the API, which costs money with every use. Only `legacy.ts` goes from one to the other.
 */
const { providers } = RegistrySchema.parse(registry);
const byId = new Map<string, ProviderEntry>(providers.map((entry) => [entry.id, entry]));

export const listProviders = (): readonly ProviderEntry[] => providers;
export const getProvider = (id: string): ProviderEntry | undefined => byId.get(id);
export const providersByCapability = (capability: Capability): ProviderEntry[] => providers.filter(({ capabilities }) => capabilities.includes(capability));
export const providersByCategory = (category: ProviderEntry["category"]): ProviderEntry[] => providers.filter((entry) => entry.category === category);

/** Whether its entry says that it can do this. Somebody unknown can do nothing. */
export const hasCapability = (id: string, capability: Capability): boolean => getProvider(id)?.capabilities.includes(capability) ?? false;

/** Tools that go by another name than what they are listed under. */
const TOOL_NAMES: ReadonlyMap<string, string> = new Map([["google", "Antigravity"]]);
/** What people call the tool behind a provider, in messages. */
export const toolName = (id: string): string => TOOL_NAMES.get(id) ?? getProvider(id)?.label ?? id;

/** Whether it draws without asking the director for money first. */
export function isFreeDrawingProvider(id: string): boolean {
  const entry = getProvider(id);
  return entry !== undefined && entry.capabilities.includes("draw") && ["free", "subscription"].includes(entry.billing.kind);
}

/** Whether every question costs something, also one whose answer can't be used. */
export const isMetered = (id: string): boolean => getProvider(id)?.billing.kind === "metered";

/** Whether what it is sent stays on this machine. Somebody unknown is never local. */
export const isLocalProvider = (id: string): boolean => getProvider(id)?.locality === "loopback";

/**
 * The last check before anything goes to a provider. ALM decides first, and refuses such a job before a worker gets it.
 * This is for a job that ALM let through and that then wants somebody else, by a mistake of ours.
 */
export function checkStays(id: string): void {
  if (!heldTo() || isLocalProvider(id)) return;
  throw new JobError(`This has to stay on this computer, so nothing was sent to ${getProvider(id)?.label ?? id}.`);
}

export type AdapterLoader = () => Promise<{ default: MakeAdapter }>;

/**
 * The adapters that are there, by the name entries use. Each line spells its import out, because a bundler only
 * takes along what it can read here.
 */
const ADAPTERS: ReadonlyMap<string, AdapterLoader> = new Map<string, AdapterLoader>([
  ["codex-cli", () => import("./adapters/codex-cli.ts")],
  ["claude-cli", () => import("./adapters/claude-cli.ts")],
  ["agy-cli", () => import("./adapters/agy-cli.ts")],
  ["openai-compatible", () => import("./adapters/openai-compatible.ts")],
  ["anthropic-http", () => import("./adapters/anthropic-http.ts")],
  ["gemini-http", () => import("./adapters/gemini-http.ts")],
  ["higgsfield", () => import("./adapters/higgsfield.ts")],
  ["fal", () => import("./adapters/fal.ts")],
  ["kie", () => import("./adapters/kie.ts")],
  ["elevenlabs", () => import("./adapters/elevenlabs.ts")],
]);

/** Loads the module of the entry's adapter. Only what is in the map can be loaded, whatever the entry says. */
export async function loadMaker(entry: ProviderEntry, adapters: ReadonlyMap<string, AdapterLoader> = ADAPTERS): Promise<MakeAdapter> {
  const load = adapters.get(entry.adapter);
  if (!load) throw new Error(`${entry.label} has no adapter yet: ${entry.adapter} isn't in ADAPTERS.`);
  return (await load()).default;
}

export const loadAdapter = async (entry: ProviderEntry, access: Access, adapters?: ReadonlyMap<string, AdapterLoader>): Promise<Adapter> => (await loadMaker(entry, adapters))(entry, access);

const loaded = new Map<string, Promise<Adapter>>();

/**
 * The adapter of somebody, made once. One that takes an API key gets it anew for each call. Nobody outside is there
 * for a job that has to stay on this machine.
 */
export async function adapterFor(id: string): Promise<Adapter> {
  checkStays(id);
  const known = loaded.get(id);
  if (known) return known;
  const entry = getProvider(id);
  if (!entry) throw new Error(`Nobody in the registry is called ${id}.`);
  const adapter = loadMaker(entry).then((make) => withKey(entry, make));
  loaded.set(id, adapter);
  adapter.catch(() => loaded.delete(id));
  return adapter;
}

/**
 * Puts somebody in the registry who isn't in its file, until what it returns is called. It is for tests, which show with
 * it that one more provider needs nothing but an entry and an adapter. The entry has to follow the rules of the file. The
 * server goes by its own copy, so nobody gets a job this way that it didn't allow.
 */
export function lendProvider(entry: ProviderEntry, make: MakeAdapter): () => void {
  if (byId.has(entry.id)) throw new Error(`There is a ${entry.id} in the registry already.`);
  const [read] = RegistrySchema.parse({ adapters: [entry.adapter], providers: [entry] }).providers;
  if (!read) throw new Error("An entry got lost.");
  byId.set(read.id, read);
  loaded.set(read.id, Promise.resolve(withKey(read, make)));
  return () => {
    byId.delete(read.id);
    loaded.delete(read.id);
  };
}

/** A fake of the provider behind the adapter, and what makes it misbehave. */
export type Bench = {
  /** How many calls that cost something have reached the fake: questions to a model, drawings and paid jobs. */
  spent: () => number;
  /** The made-up key the adapter was given. Needed when the entry has an API key. */
  secret?: string;
  /** A question the fake answers with an error. Needed for `text`. The error should repeat the key, as real ones do. */
  brokenAsk?: ModelAsk;
  /** Needed for paid jobs. The fake turns `refused` down without taking it, and takes `lost` but never answers. */
  orders?: { refused: Order; lost: Order };
};

const JOB_STEPS = ["quote", "submit", "poll", "fetch", "cancel"] as const satisfies readonly (keyof Provider)[];

/**
 * Tries the promises every adapter makes, against a fake, and says what is wrong. An empty list is a pass.
 * A promise that can't be tried counts as broken.
 */
export async function verifyAdapterContract(entry: ProviderEntry, adapter: Adapter, bench: Bench): Promise<string[]> {
  const problems = shapeProblems(entry, adapter);
  if (entry.auth.kind === "apiKey" && !bench.secret) problems.push("The bench has no secret, so nobody can see whether it leaks.");
  const signal = new AbortController().signal;
  const leaks = (what: unknown): boolean => bench.secret !== undefined && holds(what, bench.secret);
  /** Lets it fail, and looks for the key in what it threw. */
  const failing = async (step: string, work: () => Promise<unknown>): Promise<unknown> => {
    try {
      await work();
    } catch (error) {
      if (leaks(error)) problems.push(`The error from ${step} has the key in it.`);
      return error;
    }
    problems.push(`${step} didn't fail when the provider did.`);
    return undefined;
  };

  const printed = await listen(async () => {
    if (typeof adapter.probe === "function") {
      const before = bench.spent();
      try {
        if (leaks(await adapter.probe(signal))) problems.push("What probe says has the key in it.");
      } catch (error) {
        problems.push("probe threw. It has to say what is wrong.");
        if (leaks(error)) problems.push("The error from probe has the key in it.");
      }
      if (bench.spent() !== before) problems.push("probe spent something. It has to be free.");
    }

    const { models } = adapter;
    if (typeof models?.run === "function") {
      const { brokenAsk } = bench;
      if (brokenAsk) {
        // Command line tools write in the folder they are given, so it has to be a real one.
        const folder = await mkdtemp(join(tmpdir(), "alm-contract-"));
        try {
          await failing("run", () => models.run(brokenAsk, { folder, signal, call: { jobId: randomUUID(), attempt: 1, step: "contract" } }));
        } finally {
          await rm(folder, { recursive: true, force: true });
        }
      } else problems.push("The bench has no brokenAsk, so run was never seen to fail.");
    }

    // One `Provider` can do both pictures and voices.
    for (const provider of new Set([adapter.media, adapter.voice?.speech])) {
      if (typeof provider?.submit !== "function") continue;
      if (!bench.orders) {
        problems.push("The bench has no orders, so submit was never seen to fail.");
        continue;
      }
      const { refused, lost } = bench.orders;
      const beforeRefused = bench.spent();
      const no = await failing("submit, when it is refused,", () => provider.submit(refused));
      if (no && !(no instanceof NotSent)) problems.push("submit has to throw NotSent when the provider certainly has nothing.");
      if (bench.spent() !== beforeRefused) problems.push("The bench counts a refused order as spent.");
      const beforeLost = bench.spent();
      const unknown = await failing("submit, when the answer is lost,", () => provider.submit(lost));
      if (unknown instanceof NotSent) problems.push("submit threw NotSent when the answer was lost. The provider may have the job.");
      const sent = bench.spent() - beforeLost;
      if (sent > 1) problems.push(`submit sent a lost order ${sent} times. It may only go once.`);
      if (sent < 1) problems.push("The lost order never reached the provider, so nobody can see what submit does then.");
    }
  });
  if (leaks(printed)) problems.push("The key is in the log.");
  return problems;
}

/** What the entry promises, next to what is there. */
function shapeProblems({ id, capabilities, billing }: ProviderEntry, { id: ownId, unit, probe, models, draw, media, voice }: Adapter): string[] {
  const problems: string[] = [];
  if (ownId !== id) problems.push(`It calls itself ${ownId} and its entry says ${id}.`);
  if (unit !== billing.unit) problems.push(`It counts in ${unit} and its entry says ${billing.unit}.`);
  if (typeof probe !== "function") problems.push("It has no probe.");
  if (draw && billing.unit !== "none") problems.push("It draws for money without a quote. A paid drawing goes through media.");
  if (voice?.transcribe && billing.unit !== "none") problems.push("It transcribes for money without a quote. Nobody can approve a price they never saw.");

  const isWhole = (part: string, provider: Provider | undefined): boolean => {
    if (!provider) return false;
    const missing = JOB_STEPS.filter((step) => typeof provider[step] !== "function");
    if (missing.length > 0) problems.push(`Its ${part} has no ${missing.join(", ")}.`);
    // Approvals and recipes find it by this name.
    if (provider.name !== id) problems.push(`Its ${part} is called ${provider.name} and its entry says ${id}.`);
    return missing.length === 0;
  };
  const does = new Set<Capability>([
    ...(typeof models?.run === "function" ? (["text", ...models.accepts] as const) : []),
    ...(typeof draw === "function" ? (["draw"] as const) : []),
    ...(isWhole("media", media) ? (media?.makes ?? []) : []),
    ...(isWhole("speech", voice?.speech) ? (["tts"] as const) : []),
    ...(typeof voice?.transcribe === "function" ? (["stt"] as const) : []),
  ]);
  for (const one of capabilities) if (!does.has(one)) problems.push(`Its entry says ${one}, and the adapter can't.`);
  for (const one of does) if (!capabilities.includes(one)) problems.push(`The adapter does ${one}, and its entry doesn't say so.`);
  return problems;
}

/** Looks through everything, also an error's cause and its own fields, for the key as it is and as it travels. */
function holds(what: unknown, secret: string): boolean {
  const text = typeof what === "string" ? what : inspect(what, { depth: null, showHidden: true, maxStringLength: null, maxArrayLength: null, breakLength: Infinity });
  return [secret, encodeURIComponent(secret), Buffer.from(secret).toString("base64")].some((form) => text.includes(form));
}

/** Runs something and returns all it printed. It is still printed. */
async function listen(work: () => Promise<void>): Promise<string> {
  let heard = "";
  const streams = [process.stdout, process.stderr];
  const writes = streams.map((stream) => stream.write);
  for (const [index, stream] of streams.entries()) {
    stream.write = ((...args: Parameters<typeof stream.write>) => {
      heard += typeof args[0] === "string" ? args[0] : Buffer.from(args[0]).toString();
      return Reflect.apply(writes[index] as typeof stream.write, stream, args) as boolean;
    }) as typeof stream.write;
  }
  try {
    await work();
  } finally {
    for (const [index, stream] of streams.entries()) stream.write = writes[index] as typeof stream.write;
  }
  return heard;
}
