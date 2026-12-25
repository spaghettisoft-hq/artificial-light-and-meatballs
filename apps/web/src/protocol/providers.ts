import registry from "../../../../providers/registry.json" with { type: "json" };

/** What a provider counts in. Amounts in two units are never added up. */
export type Unit = "none" | "credits" | "usd";
export type ProviderInfo = { id: string; label: string; capabilities: readonly string[]; unit: Unit; billing: "free" | "subscription" | "metered" | "quoted" };

/** Everybody ALM can work with, by their id. `providers/registry.json` is the only list. */
export const PROVIDERS: ReadonlyMap<string, ProviderInfo> = new Map(
  registry.providers.map(({ id, label, capabilities, billing }) => [id, { id, label, capabilities, unit: billing.unit as Unit, billing: billing.kind as ProviderInfo["billing"] }]),
);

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

/** Who somebody in the settings or on a draft is, in words. */
export function vendorName(written: string): string {
  const id = canonicalId(written);
  return FAMILIAR.get(id) ?? PROVIDERS.get(id)?.label ?? written;
}
