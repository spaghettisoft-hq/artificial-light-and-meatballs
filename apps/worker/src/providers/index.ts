import type { Config } from "../config.ts";
import type { Provider } from "./provider.ts";
import { listProviders, loadMaker } from "./registry.ts";
import type { Adapter } from "./types.ts";
import { withKey } from "./with-key.ts";

export type Providers = ReadonlyMap<string, Provider>;

export const byName = (providers: readonly Provider[]): Providers => new Map(providers.map((one) => [one.name, one]));

export type Probe = Adapter["probe"];

/** Loaded here, because connecting can't wait. Whoever works on a subscription is asked through `agents` instead. */
const sellers = await Promise.all(
  listProviders().filter(({ enabledByDefault, billing }) => enabledByDefault && billing.kind === "quoted").map(async (entry) => ({ entry, make: await loadMaker(entry) })),
);

/** Who ALM may send paid work to: everybody in the registry who names a price first and is switched on. Nobody else can be reached, whatever a recipe says. */
export function connect(config: Config): Providers {
  return byName(sellersAt(config).flatMap(({ adapter: { media, voice } }) => media ?? voice?.speech ?? []));
}

/** How to see whether the director is signed in at whoever has a sign-in of its own on this machine. It is free. */
export const signIns = (config: Config): ReadonlyMap<string, Probe> =>
  new Map(sellersAt(config).flatMap(({ entry, adapter }) => (entry.auth.kind === "inAppLogin" ? [[entry.id, adapter.probe]] : [])));

function sellersAt(config: Config) {
  const commands = new Map([["higgsfield", config.higgsfield]]);
  return sellers.map(({ entry, make }) => {
    const command = commands.get(entry.id);
    return { entry, adapter: withKey(entry, make, { ...(command !== undefined && { command }) }) };
  });
}
