import type { TextSlot } from "../player/cards/design";

export type Words = Record<TextSlot, string>;

export const NO_WORDS: Words = { title: "", line: "", fine: "" };

/** "A poster for" says what he is making. It is not what the poster says. */
const KIND = String.raw`(?:poster|flyer|social card|card|thumbnail|banner|cover|logo|image|picture|graphic|ad)`;
const ASKING = new RegExp(String.raw`^(?:(?:make|design|create|i need|i want|we need)\s+)?(?:me\s+)?(?:an?\s+|the\s+)?(?:[a-z]+\s+)?${KIND}\s+(?:for|about|of|that says|saying|with)\s+`, "iu");

/**
 * Turns an idea into the words on a picture. Words in quotes are the headline as they stand. Otherwise the
 * first line or sentence leads, the second goes under it, and the rest is small.
 */
export function wordsFrom(idea: string): Words {
  const quoted = [...idea.matchAll(/[“"]([^”"]+)[”"]/gu)].map(([, words = ""]) => words.trim()).filter(Boolean);
  if (quoted.length > 0) return pack(quoted);
  const lines = idea.split(/\n+/).map((line) => line.trim()).filter(Boolean);
  const [first = "", ...rest] = lines.length > 1 ? lines : idea.trim().split(/(?<=[.!?])\s+/u);
  return pack([upper(first.replace(ASKING, "")), ...rest]);
}

const pack = ([title = "", line = "", ...fine]: readonly string[]): Words => ({ title: bare(title), line: bare(line), fine: bare(fine.join("\n")) });

/** One short sentence on a picture takes no full stop. Two do, and a question keeps its mark. */
const bare = (text: string): string => (/[.!?…]\s/u.test(text) || text.endsWith("..") ? text : text.replace(/\.$/u, ""));

const upper = (text: string): string => text.charAt(0).toLocaleUpperCase() + text.slice(1);
