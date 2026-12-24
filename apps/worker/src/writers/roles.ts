import type { DataOf } from "../../../web/src/protocol/index.ts";
import type { Snapshot } from "../snapshot.ts";
import { rowsOf } from "./breakdown.ts";
import { plainly } from "./lines.ts";
import { called } from "./shots.ts";

type Line = DataOf<"pitch">["lines"][number];

/** Somebody of the cast in a part that the director only described. `said` is every way his idea says it, in small letters. */
export type Role = { role: string; name: string; said: readonly string[] };

const AND = /(\s+and\s+|\s*[&/,+]\s*)/i;
const bare = (words: string): string => plainly(words).replace(/^(?:the|an?) /, "");
const inWords = (text: string, words: string): boolean => new RegExp(`(?<![\\p{L}\\p{N}])${escaped(words)}(?![\\p{L}\\p{N}])`, "u").test(text);
const escaped = (words: string): string => words.replace(/[\\^$.*+?()[\]{}|]/g, "\\$&").replace(/ /g, "[\\s-]+");

/**
 * Who plays what, as far as that can be. Somebody he calls by name is never recast: a role is a word, so his idea has
 * it in small letters somewhere, and nobody in ALM is called that.
 */
export function rolesIn(now: Snapshot, cast: readonly { role: string; name: string }[]): Role[] {
  const { idea = "" } = now.project.data;
  const names = new Set(now.list("character").map(({ data }) => plainly(data.name)));
  const speakers = new Set(rowsOf(now, "idea").flatMap(({ speaker }) => speaker.split(AND).map(bare)));
  return cast.flatMap(({ role, name }) => {
    const [word, who] = [bare(role), called([...now.cast, ...now.players], name)];
    if (!who || !word || names.has(word) || !inWords(idea, word)) return [];
    // "A talk show host" speaks as "Host".
    return [{ role: word, name: who.data.name, said: [word, ...[...speakers].filter((one) => one && !names.has(one) && word.endsWith(` ${one}`))] }];
  });
}

/** The roles of a script: those the editor names, and those the film has already. The brief says them, so the editor needn't again. */
export function rolesOf(now: Snapshot, cast: readonly { role: string; name: string }[]): Role[] {
  const said = rolesIn(now, cast);
  const before = rolesIn(now, (now.project.data.casting ?? []).flatMap(({ role, characterId }) => {
    const name = now.get("character", characterId)?.data.name;
    return name ? [{ role, name }] : [];
  }));
  return [...said, ...before.filter(({ role }) => !said.some((one) => one.role === role))];
}

/** A line with whoever plays a role under their own name. What is said in it stays, or "the host" in it becomes "the Gail". */
export function recast(line: Line, roles: readonly Role[]): Line {
  if (roles.length === 0) return line;
  const speaker = line.speaker?.split(AND).map((one) => roles.find(({ said }) => said.includes(bare(one)))?.name ?? one).join("");
  const action = roles.reduce((words, { name, said }) => said.reduce((text, one) => {
    const large = one.charAt(0).toUpperCase() + one.slice(1);
    return text.replace(new RegExp(`(?<![\\p{L}\\p{N}-])(?:[Tt]he\\s+(?:${escaped(one)}|${escaped(large)})|${escaped(large)})(?![\\p{L}\\p{N}])`, "gu"), () => name);
  }, words), line.action ?? "");
  return { ...line, ...(speaker && { speaker }), ...(action && { action }) };
}

/** Says at the first words of everybody who plays a role which one it is, so that he sees who was cast. */
export function introduced(parts: readonly (readonly Line[])[], roles: readonly Role[]): Line[][] {
  const first = new Map(roles.flatMap(({ role, name }) => {
    const id = parts.flat().find(({ speaker, text }) => text && speaker === name)?.id;
    return id ? [[id, `As the ${role}.`] as const] : [];
  }));
  return parts.map((lines) => lines.map((line) => (first.has(line.id) ? { ...line, action: [first.get(line.id), line.action].filter(Boolean).join(" ") } : line)));
}

/** What an action calls somebody with a large letter, as if it were their name: "the Founder". */
const CALLED = /(?<![\p{L}\p{N}])[Tt]he\s+(\p{Lu}[\p{L}-]+(?:\s+\p{Lu}[\p{L}-]+)?)(?![\p{L}\p{N}])/gu;

/**
 * Roles that are still in an action where nobody has that name any more. They are left over from a writer who called
 * somebody "Founder", or from his idea, which only has the word in small letters.
 */
export function strayRoles(now: Snapshot, speakers: readonly string[], actions: readonly string[]): string | undefined {
  const { idea = "" } = now.project.data;
  const names = new Set([...now.list("character").map(({ data }) => bare(data.name)), ...speakers.flatMap((one) => one.split(AND).map(bare))]);
  const theirs = new Set(now.list("pitch").flatMap(({ data }) => data.lines.flatMap(({ speaker = "" }) => speaker.split(AND).map(bare))));
  const isRole = (words: string): boolean => words !== "" && !names.has(words) && (theirs.has(words) || inWords(idea, words) || inWords(idea, `${words}s`));
  const found = actions.flatMap((text) => [...text.matchAll(CALLED)].flatMap(([, words = ""]) => (names.has(bare(words)) ? [] : ([words, words.split(/\s+/)[0] ?? ""].find((one) => isRole(bare(one))) ?? []))));
  return found.length > 0 ? `nobody is called ${[...new Set(found)].map((one) => `“${one}”`).join(" or ")}, and an \`action\` says it. Use their name, or small letters for somebody without one` : undefined;
}
