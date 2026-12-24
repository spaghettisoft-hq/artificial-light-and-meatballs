import { readFile } from "node:fs/promises";

const FOLDER = new URL("../../../../agents/", import.meta.url);

/** One role from `agents/`, such as `writer` or `panel/pace`. Read each time, so an edit counts at once. */
export async function readRole(name: string): Promise<string> {
  return (await readFile(new URL(`${name}.md`, FOLDER), "utf8")).trim();
}

/** A heading and its text, or nothing when there is nothing to say. */
export function part(heading: string, text: string | readonly string[]): string {
  const body = typeof text === "string" ? text.trim() : text.join("\n").trim();
  return body ? `# ${heading}\n\n${body}` : "";
}

export const page = (...parts: readonly string[]): string => parts.filter(Boolean).join("\n\n");
