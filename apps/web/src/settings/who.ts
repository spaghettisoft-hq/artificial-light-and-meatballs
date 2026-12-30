import registry from "../../../../providers/registry.json" with { type: "json" };
import { clipModelAt, modelNamed } from "../production/models/models";
import { money } from "../protocol/credits";
import { canonicalId, PROVIDERS, type ProviderInfo, writtenName } from "../protocol/providers";
import type { ModelStanding, Vendor } from "../protocol/settings";
import type { Connections } from "../store/providers";
import { capOf, hasKey } from "./connections";
import type { Work } from "./sent";
import { type Standing, versionOf } from "./words";

/**
 * One name for one thing on this page. The subscription that `codex` signs in to is ChatGPT, and it is called that
 * everywhere here. Only where its program has to be named, to sign in, is it Codex.
 */
export const nameOf = (id: string): string => (id === "codex" ? "ChatGPT" : (PROVIDERS.get(id)?.label ?? id));

/** The same, for a name in the settings, such as `anthropic` for Claude. */
export const vendorLabel = (vendor: Vendor): string => nameOf(canonicalId(vendor));

/** What the page knows about everybody, without asking anyone new. */
export type Heard = { connections: Connections; models: readonly ModelStanding[] };

export const modelOf = ({ models }: Heard, id: string): ModelStanding | undefined => models.find(({ vendor }) => vendor === writtenName(id));

/** How it is with somebody, in a word or two, and whether they can work right now. `wasConnected` once they were ever connected. */
export type State = Standing & { wasConnected: boolean };

const QUIET = (words: string): State => ({ tone: "quiet", words, isAble: false, wasConnected: false });

export function stateOf(info: ProviderInfo, heard: Heard, now = new Date()): State {
  const model = modelOf(heard, info.id);
  if (info.auth.kind === "apiKey") {
    if (!hasKey(heard.connections, info)) return QUIET("No API key");
    if (info.billing !== "metered") return { tone: "done", words: "Connected", isAble: true, wasConnected: true };
    const cap = capOf(heard.connections, info.id);
    if ((cap?.capHundredths ?? 0) <= 0) return { tone: "attention", words: "Needs a monthly cap", isAble: false, wasConnected: true };
    if ((cap?.remainingHundredths ?? 0) <= 0) return { tone: "attention", words: "This month’s cap is used up", isAble: false, wasConnected: true };
    return fromModel(model, now) ?? { tone: "done", words: "Connected", isAble: true, wasConnected: true };
  }
  if (info.isLocal) {
    if (!model || model.state === "broken") return QUIET("Not running");
    if (model.state === "signIn") return { tone: "attention", words: "No model yet", isAble: false, wasConnected: true };
    return { tone: "done", words: "Running", isAble: true, wasConnected: true };
  }
  if (!model || model.state === "signIn") return QUIET("Not signed in");
  return fromModel(model, now) ?? QUIET("Not signed in");
}

function fromModel(model: ModelStanding | undefined, now: Date): State | undefined {
  if (!model) return undefined;
  const until = model.until ? new Date(model.until) : undefined;
  if (model.state === "limit" && (!until || until > now)) return { tone: "attention", words: until ? `Used up until ${dayAndTime(until)}` : "Used up for now", isAble: false, wasConnected: true };
  if (model.state === "signIn") return { tone: "danger", words: "Signed out", isAble: false, wasConnected: true };
  if (model.state === "broken") return { tone: "attention", words: "Stopped halfway last time", isAble: true, wasConnected: true };
  return { tone: "done", words: "Connected", isAble: true, wasConnected: true };
}

const dayAndTime = (date: Date): string => date.toLocaleString("en-US", { weekday: "long", hour: "numeric", minute: "2-digit" });

type Entry = (typeof registry.providers)[number];
const ENTRIES: ReadonlyMap<string, Entry> = new Map(registry.providers.map((entry) => [entry.id, entry]));
type Prices = Readonly<Record<string, { input: number; output: number }>>;

/** Which of its models somebody uses for a job, in its own words. What the worker said counts more than the registry. */
export function modelWords(info: ProviderInfo, heard: Heard, work: Work = "write"): string | undefined {
  const said = modelOf(heard, info.id)?.model;
  if (work === "write" && said) return info.isLocal ? said : versionOf(said);
  const models: Readonly<Record<string, string | undefined>> | undefined = ENTRIES.get(info.id)?.models;
  // A clip's model has a name of its own in Production, which says it the same way.
  if (work === "film") return modelNamed(models?.video)?.name ?? clipModelAt(info.id)?.name;
  const id = models?.[{ write: "writer", look: "writer", draw: "draw", film: "video", speak: "voice" }[work]];
  return id ? versionOf(id) : undefined;
}

/** What somebody costs, in a few words. */
export function costWords({ id, billing, unit }: ProviderInfo): string {
  if (billing === "free") return "Free";
  if (billing === "subscription") return "Included in your subscription";
  if (billing === "quoted") return `Priced per request, in ${unit === "usd" ? "dollars" : "credits"}. You approve each price first`;
  const entry = ENTRIES.get(id);
  const prices = (entry?.billing as { prices?: Prices } | undefined)?.prices;
  const writer = entry?.models?.writer;
  const price = writer ? prices?.[writer] : undefined;
  if (!price) return "Paid by use, up to your monthly cap";
  return `${money("usd", price.input * 100)} in, ${money("usd", price.output * 100)} out per million tokens`;
}

/** The short form, beside a name in a list. */
export function payWords({ billing, unit, isLocal }: ProviderInfo): string {
  if (isLocal) return "Free, on this computer";
  if (billing === "subscription") return "Uses your subscription";
  if (billing === "metered") return "Paid by use";
  return `Priced in ${unit === "usd" ? "dollars" : "credits"}`;
}

/** The kinds of payment, in the order a picker shows them. */
export const KINDS = [
  { id: "subscription", title: "Use a subscription", isFolded: false },
  { id: "free", title: "Run on this computer", isFolded: true },
  { id: "metered", title: "Pay per use", isFolded: true },
  { id: "quoted", title: "Priced per request", isFolded: false },
] as const satisfies readonly { id: ProviderInfo["billing"]; title: string; isFolded: boolean }[];

/** What the button says that connects somebody. */
export function connectWords(info: ProviderInfo, state: State): string {
  if (info.auth.kind === "apiKey") return state.wasConnected ? "Set a cap" : "Add API key";
  if (info.auth.kind === "none") return "Set up";
  return "Sign in";
}
