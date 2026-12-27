import { accessSync, constants, readFileSync, statSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import * as z from "zod/mini";
import type { Runtime } from "./manifest.ts";

/**
 * A pack is what a model needs to run that ALM doesn't bring along, such as Python with MLX or PyTorch in it. ALM never installs one,
 * and never runs `pip`. The director puts it on this computer and says in `packs/<adapter>/pack.json`, in the tools folder, where it is:
 *
 *     { "version": 1, "python": "/a/python/with/mlx-audio/in/it", "home": "/the/model/makers/own/checkout" }
 *     { "version": 1, "command": ["/a/program", "--that", "speaks ALM's protocol itself"] }
 *
 * With `python`, ALM's own small program for that adapter runs in it. `home` is for models whose makers ship a folder and no package.
 * `apps/api/src/tools/catalog.rs` looks for the same file.
 */
export const PACKS = "packs";
/** One folder in the tools folder holds all of them, so no model can have its name. */
const FILE = "pack.json";

const whole = z.string().check(z.refine((path) => isAbsolute(path), "This has to be a whole path."));
const file = z.union([
  z.strictObject({ version: z.literal(1), python: whole, home: z.optional(whole) }),
  z.strictObject({ version: z.literal(1), command: z.tuple([whole], z.string()) }),
]);
export type Pack = z.infer<typeof file>;

/** Whether a model only runs with a pack. The other runtimes are part of ALM or of the system. */
export const needsPack = ({ runtime }: { runtime: Runtime }): boolean => runtime === "mlx" || runtime === "cuda" || runtime === "cli";

export const isAdapterName = (name: string): boolean => name.length <= 40 && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(name);

/** The pack for an adapter, or nothing when there is none that could start. It only looks. */
export function findPack(adapter: string, folder: string): Pack | undefined {
  // Its name is the name of a folder, and it never leads out of this one.
  if (!isAdapterName(adapter)) return undefined;
  try {
    const pack = file.parse(JSON.parse(readFileSync(join(folder, PACKS, adapter, FILE), "utf8")));
    const program = "python" in pack ? pack.python : pack.command[0];
    accessSync(program, constants.X_OK);
    return statSync(program).isFile() ? pack : undefined;
  } catch {
    return undefined;
  }
}

/** Where to say which pack it is, for a sentence to the director. */
export const packPlace = (adapter: string): string => `${PACKS}/${adapter}/${FILE}`;
