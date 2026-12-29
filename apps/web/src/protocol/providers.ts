import registry from "../../../../providers/registry.json" with { type: "json" };

/** What a provider counts in. Amounts in two units are never added up. */
export type Unit = "none" | "credits" | "usd";
export type ProviderInfo = {
  id: string;
  label: string;
  category: "llm" | "media" | "voice";
  capabilities: readonly string[];
  unit: Unit;
  billing: "free" | "subscription" | "metered" | "quoted";
  /** How the director connects it. `slot` is where its API key goes. */
  auth: { kind: "cli" | "apiKey" | "inAppLogin" | "none"; slot?: string | undefined; helpUrl?: string | undefined };
  /** What it is sent never leaves this computer. */
  isLocal: boolean;
  /** Where it answers, for one on this computer. */
  baseUrl?: string | undefined;
};

/** Everybody ALM can work with, by their id. `providers/registry.json` is the only list. */
export const PROVIDERS: ReadonlyMap<string, ProviderInfo> = new Map(
  registry.providers.map(({ id, label, category, capabilities, billing, auth, locality, http }): [string, ProviderInfo] => [
    id,
    {
      id, label, capabilities, category: category as ProviderInfo["category"], unit: billing.unit as Unit, billing: billing.kind as ProviderInfo["billing"],
      auth: auth as ProviderInfo["auth"], isLocal: locality === "loopback", baseUrl: http?.baseUrl,
    },
  ]),
);

/** Whether somebody can write and choose, by what their entry says. */
export const canWrite = ({ capabilities }: ProviderInfo): boolean => capabilities.includes("text") && capabilities.includes("json");

/** Whether somebody draws for nothing for each picture: on this computer, or on a subscription. */
export const isFreeDrawer = (id: string): boolean => {
  const info = PROVIDERS.get(id);
  return info !== undefined && info.capabilities.includes("draw") && (info.billing === "free" || info.billing === "subscription");
};

/** Somebody who isn't in the registry is from before it, and everything was in credits then. */
export const unitOf = (provider: string): Unit => PROVIDERS.get(provider)?.unit ?? "credits";

/**
 * The four names that don't mean in the settings what they mean in the registry. Settings, the `writer.vendor` of a
 * draft and the worker's report were there first, and in them `anthropic` and `openai` are the subscriptions. Those
 * two are `claude` and `codex` in the registry, whose own `anthropic` and `openai` cost money with every use. So the
 * two APIs go by another name there. Everybody else goes by their id. `crates/core/src/providers.rs` has the same four.
 */
const WRITTEN: ReadonlyMap<string, string> = new Map([["anthropic", "claude"], ["openai", "codex"], ["anthropic-api", "anthropic"], ["openai-api", "openai"]]);
const NAME_OF: ReadonlyMap<string, string> = new Map([...WRITTEN].map(([name, id]) => [id, name]));

/** The registry's id for a name in the settings, a draft or the worker's report. */
export const canonicalId = (written: string): string => WRITTEN.get(written) ?? written;
/** The name that stands for an id in the settings, a draft and the worker's report. */
export const writtenName = (id: string): string => NAME_OF.get(id) ?? id;

/** What the director calls the three that every studio started with. */
const FAMILIAR: ReadonlyMap<string, string> = new Map([["claude", "Claude"], ["codex", "GPT"], ["google", "Gemini"]]);

/** Who drew a picture, in words. `codex` is the way to ChatGPT, and it is ChatGPT that draws. */
export const drawerName = (id: string): string => (id === "codex" ? "ChatGPT" : (FAMILIAR.get(id) ?? PROVIDERS.get(id)?.label ?? id));

/** Who somebody in the settings or on a draft is, in words. */
export function vendorName(written: string): string {
  const id = canonicalId(written);
  return FAMILIAR.get(id) ?? PROVIDERS.get(id)?.label ?? written;
}
