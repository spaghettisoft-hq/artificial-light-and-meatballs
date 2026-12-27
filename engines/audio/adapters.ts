import { existsSync } from "node:fs";
import { shipped } from "../shipped.ts";
import { ToolsError } from "../tools/folder.ts";
import type { Plan, TtsAdapter } from "../voice/adapter.ts";
import type { AudioTask } from "./manifest.ts";

/**
 * How one kind of model runs. Each is a file in `adapters/`, by the name that the catalog has for it, and nothing lists them: put a
 * file there, and a model in the catalog can name it. An adapter either speaks in ALM's own voice process, or names the program in
 * `runners/` that ALM starts with the director's pack.
 */
export type Adapter = VoiceAdapter | ProgramAdapter;
/** Runs in ALM's own process for voices, on a library that comes with ALM. */
export type VoiceAdapter = { does: readonly ["tts"]; voice: (plan: Plan) => TtsAdapter };
/** Runs with a pack. `script` is ALM's side of it, for a pack that is a Python. */
export type ProgramAdapter = { does: readonly AudioTask[]; script: string };

const home = (name: string): URL => shipped(`adapter-${name}.js`, new URL(`./adapters/${name}.ts`, import.meta.url));

/** Only the adapter that is used gets loaded, so a broken library never stops another one. `find` says where they are, for a test. */
export async function loadAdapter(name: string, find: (name: string) => URL = home): Promise<Adapter> {
  const file = /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(name) ? find(name) : undefined;
  if (!file || !existsSync(file)) throw new ToolsError(`ALM has no adapter called ${name}. Choose another model.`);
  return ((await import(file.href)) as { adapter: Adapter }).adapter;
}
