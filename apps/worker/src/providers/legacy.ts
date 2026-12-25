import { canonicalId, writtenName } from "../../../web/src/protocol/providers.ts";
import type { Vendor } from "../../../web/src/protocol/settings.ts";
import type { Model } from "../agents/types.ts";
import { getProvider } from "./registry.ts";

export type { Vendor };

/**
 * Settings, drafts and the worker's own report have a name for each provider that isn't always its id. In them
 * `anthropic` and `openai` are the command line tools that are signed in on this machine, as they were before there
 * was a registry, and the APIs that cost money with every use are `anthropic-api` and `openai-api`. Everything in the
 * worker goes by the ids in `providers/registry.json`. The two meet only here, and `protocol/providers.ts` has the names.
 */

/** Who a name from the API stands for. Nobody when it isn't in the registry, such as one a person made up. */
export const fromVendor = (vendor: Vendor): string | undefined => getProvider(canonicalId(vendor))?.id;

/** What the API calls a provider. */
export const toVendor = (provider: string): Vendor => writtenName(provider);

/** Who plays a model, whichever way it was named. */
export function providerIn(model: Model): string {
  if (model.provider !== undefined) return model.provider;
  const provider = fromVendor(model.vendor);
  if (provider === undefined) throw new Error(`Nobody in the registry goes by the API's name ${model.vendor}.`);
  return provider;
}

/** A model as the API keeps it, on a draft or a script. */
export const signed = (model: Model): { vendor: Vendor; model: string } => ({ vendor: toVendor(providerIn(model)), model: model.model });
