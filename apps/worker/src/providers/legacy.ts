import type { Vendor } from "../../../web/src/protocol/settings.ts";
import type { Model } from "../agents/types.ts";

export type { Vendor };

/**
 * The API and the web app still name three companies, and mean the command line tools that are signed in on this
 * machine. Everything in the worker goes by the ids in `providers/registry.json`, where `anthropic` and `openai`
 * are the APIs that cost money with every use. The two meet only here, until the API reads the registry too. Until then
 * it refuses a whole report over one name it doesn't know, so nobody else's name may go out.
 */
const PROVIDER_OF = { anthropic: "claude", openai: "codex", google: "google" } as const satisfies Record<Vendor, string>;
const VENDOR_OF: ReadonlyMap<string, Vendor> = new Map((Object.keys(PROVIDER_OF) as Vendor[]).map((vendor) => [PROVIDER_OF[vendor], vendor]));

/** Who a name from the API stands for. Nobody when it isn't one of its three, such as one a person made up. */
export function fromVendor(vendor: Vendor): string;
export function fromVendor(vendor: string): string | undefined;
export function fromVendor(vendor: string): string | undefined {
  return Object.hasOwn(PROVIDER_OF, vendor) ? PROVIDER_OF[vendor as Vendor] : undefined;
}

/** What the API calls a provider. Nothing when it has no name for it yet. */
export const toVendor = (provider: string): Vendor | undefined => VENDOR_OF.get(provider);

/** Who plays a model, whichever way it was named. */
export function providerIn(model: Model): string {
  if (model.provider !== undefined) return model.provider;
  // The type says it is one of the three. What was stored or sent may not be.
  const vendor: string = model.vendor;
  const provider = fromVendor(vendor);
  if (provider === undefined) throw new Error(`Nobody in the registry goes by the API's name ${vendor}.`);
  return provider;
}

/** A model as the API keeps it, on a draft or a script. */
export function signed(model: Model): { vendor: Vendor; model: string } {
  const provider = providerIn(model);
  const vendor = toVendor(provider);
  if (!vendor) throw new Error(`The API has no name for ${provider} yet.`);
  return { vendor, model: model.model };
}
