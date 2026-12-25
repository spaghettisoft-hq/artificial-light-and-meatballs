import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { shipped } from "../../../../engines/shipped.ts";

const OWN = fileURLToPath(shipped("agents/", new URL("../../../../agents/", import.meta.url)));

/** One role from `agents/`, or from `ALM_AGENTS_DIR`, such as `writer` or `panel/pace`. Read each time, so an edit counts at once. */
export async function readRole(name: string): Promise<string> {
  return (await readFile(join(process.env.ALM_AGENTS_DIR || OWN, `${name}.md`), "utf8")).trim();
}

/** A heading and its text, or nothing when there is nothing to say. */
export function part(heading: string, text: string | readonly string[]): string {
  const body = typeof text === "string" ? text.trim() : text.join("\n").trim();
  return body ? `# ${heading}\n\n${body}` : "";
}

export const page = (...parts: readonly string[]): string => parts.filter(Boolean).join("\n\n");
