import type { Config } from "../config.ts";
import type { Provider } from "./provider.ts";
import { listProviders, loadMaker } from "./registry.ts";

export type Providers = ReadonlyMap<string, Provider>;

export const byName = (providers: readonly Provider[]): Providers => new Map(providers.map((one) => [one.name, one]));

/** Loaded here, because connecting can't wait. Whoever works on a subscription is asked through `agents` instead. */
const sellers = await Promise.all(
  listProviders().filter(({ enabledByDefault, billing }) => enabledByDefault && billing.kind === "quoted").map(async (entry) => ({ entry, make: await loadMaker(entry) })),
);

/** Who ALM may send paid work to: everybody in the registry who names a price first and is switched on. Nobody else can be reached, whatever a recipe says. */
export function connect(config: Config): Providers {
  const commands = new Map([["higgsfield", config.higgsfield]]);
  return byName(sellers.flatMap(({ entry, make }) => {
    const command = commands.get(entry.id);
    const { media, voice } = make(entry, { ...(command !== undefined && { command }) });
    return media ?? voice?.speech ?? [];
  }));
}
