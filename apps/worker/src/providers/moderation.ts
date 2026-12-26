import type { Moderation } from "../../../web/src/protocol/kinds.ts";

/** Where a provider says what kind of trouble it was, whatever it calls that. What it only says in words is read last. */
const CODES = new Set(["type", "code", "error_type", "errortype", "error_code", "errorcode", "failcode", "fail_code", "status", "reason", "state"]);

/** A code that stands where others have a sentence, such as `{ error: "ip_detected" }`. */
const TOKEN = /^(?:nsfw|[a-z0-9]+(?:[_.-][a-z0-9]+)+)$/i;

const BY_CODE: readonly (readonly [Moderation, RegExp])[] = [
  ["nsfw", /nsfw/i],
  ["ip_detected", /\bip_detected\b|copyright|trademark|intellectual_?property/i],
  ["content_policy", /content_?(?:policy|moderation|violation|filter)|policy_?violation/i],
  ["safety_filter", /safety|moderat|sensitive|prohibited|flagged/i],
];
/** The same in a sentence. "Policy" alone is also about how often somebody may ask. */
const BY_WORDS: readonly (readonly [Moderation, RegExp])[] = [
  ["nsfw", /\bnsfw\b/i],
  ["ip_detected", /\b(?:ip_detected|copyright(?:ed)?|trademark(?:ed)?|intellectual[ _]property)\b/i],
  ["content_policy", /\bcontent[ _-](?:policy|policies|moderation|guidelines)(?:[ _-]violations?)?\b|\busage polic(?:y|ies)\b|\bpolicy[ _-]violation\b/i],
  ["safety_filter", /\b(?:safety|content|moderation)[ _-](?:filter|system|check|checker)(?:s|ed)?\b|\bmoderation\b|\bsensitive (?:content|information|words?)\b|\b(?:prohibited|inappropriate|explicit|unsafe) content\b|\bflagged (?:as|by|for)\b/i],
];

/** What a filter had against it, by a code or a sentence of the provider's. */
export const moderationOf = (word: string): Moderation | undefined => find(BY_CODE, word) ?? moderationIn(word);
export const moderationIn = (sentence: string): Moderation | undefined => find(BY_WORDS, sentence);

/**
 * Whether an answer is a filter's no, and which. A code counts before a sentence, wherever the two are. When nobody can
 * tell, it isn't one, and then the job ends like any other that failed.
 */
export function moderationFrom(said: unknown): Moderation | undefined {
  const [codes, tokens, words] = [[] as string[], [] as string[], [] as string[]];
  const read = (value: unknown, key = ""): void => {
    if (typeof value === "string") (CODES.has(key.toLowerCase()) ? codes : TOKEN.test(value.trim()) ? tokens : words).push(value);
    // Somebody's own prompt can come back in it, and that says nothing about the answer.
    else if (typeof value === "object" && value !== null) for (const [name, inside] of Object.entries(value)) if (!/^(?:input|prompt|params?|ctx)$/i.test(name)) read(inside, Array.isArray(value) ? key : name);
  };
  read(said);
  for (const code of [...codes, ...tokens]) {
    const found = find(BY_CODE, code);
    if (found) return found;
  }
  for (const sentence of [...codes, ...tokens, ...words]) {
    const found = moderationIn(sentence);
    if (found) return found;
  }
  return undefined;
}

const find = (all: readonly (readonly [Moderation, RegExp])[], text: string): Moderation | undefined => all.find(([, one]) => one.test(text))?.[0];
