import type { Config } from "../config.ts";
import { higgsfieldCli } from "./higgsfield/cli.ts";
import { higgsfield } from "./higgsfield/higgsfield.ts";
import type { Provider } from "./provider.ts";

export type Providers = ReadonlyMap<string, Provider>;

export const byName = (providers: readonly Provider[]): Providers => new Map(providers.map((one) => [one.name, one]));

/** Who ALM may send work to. An adapter that isn't here can't be reached, whatever a recipe says. */
export const connect = (config: Config): Providers => byName([higgsfield({ cli: higgsfieldCli(config.higgsfield) })]);
