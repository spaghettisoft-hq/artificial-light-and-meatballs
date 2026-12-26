import { PROVIDERS } from "../protocol/providers";

/** Words that go out another way than they were written. */
export type Reworded = { from: string; to: string };
export type Outgoing = { prompt: string; changes: Reworded[] };

/** `to` may look at what was found, and at the words after it. */
type Rule = { find: RegExp; to: string | ((found: string, after: string) => string) };

/** "Pixar", "Disney/Pixar's", "Pixar-style 3D animation": the name and whatever only says once more that it is a look. */
const studio = (name: string): RegExp => new RegExp(`(?<![\\p{L}\\p{N}])(?:${name})(?:['’]s)?(?:[- ](?:style|like|esque|inspired|quality))?(?:[- ]3D)?(?:[- ](?:animation|animated|cartoon))?(?![\\p{L}\\p{N}])`, "giu");
const FEATURE = "stylized feature-film 3D animation";
const STUDIOS: readonly Rule[] = [
  { find: studio("(?:Walt )?Disney(?: ?[/&-] ?| )Pixar|Pixar(?: Animation Studios)?"), to: FEATURE },
  { find: studio("(?:Studio )?Ghibli"), to: "hand-painted feature-film 2D animation" },
  { find: studio("(?:Walt )?Disney(?: Animation)?(?: Studios)?"), to: "classic feature-film animation" },
  { find: studio("DreamWorks(?: Animation)?|Illumination (?:Entertainment|Studios)|Blue Sky Studios"), to: FEATURE },
  { find: studio("Aardman(?: Animations)?|Laika Studios"), to: "handmade stop-motion animation" },
  { find: studio("Marvel Studios|Lucasfilm|Warner Bros\\.?(?: Pictures)?"), to: "big-screen feature film" },
];

const YOUNG = ["one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven", "twelve", "thirteen", "fourteen", "fifteen", "sixteen", "seventeen"].join("|");
const AGE = `(?:1[0-7]|[1-9]|${YOUNG})`;
/** What is that old and nobody at all, such as a whisky. */
const THING = /^\s+(?:[\p{L}-]+\s+)?(?:whisk(?:e)?y|scotch|bourbon|rum|wine|cheese|car|truck|house|building|tree|laptop|phone|computer|brand|company|recipe|dog|cat|horse)s?\b/iu;
/** Somebody is named right after the age, maybe after a word or two about them. */
const SOMEBODY = /^\s+(?:[\p{L}-]+\s+){0,2}(?:girl|boy|kid|child|children|son|daughter|grandson|granddaughter|grandchild|nephew|niece|brother|sister|twins?|student|pupil|actor|hero|character|human|person|teen|teenager|cousin|friend|dancer|singer|player)s?\b/iu;
const AGES: readonly Rule[] = [
  { find: new RegExp(`\\b(an?\\s+)?${AGE}(?:-|\\s+)?(?:year|yr)s?(?:-|\\s+)olds?\\b`, "giu"), to: (found, after) => {
    if (THING.test(after)) return found;
    if (/olds$/i.test(found)) return "young children";
    const article = /^(an?)\s/i.exec(found)?.[1];
    // "Tim is eight years old." says it about somebody who was named already.
    const young = SOMEBODY.test(after) || (!article && /years|yrs/i.test(found)) ? "young" : "young person";
    return article ? `${article.startsWith("A") ? "A" : "a"} ${young}` : young;
  } },
  { find: new RegExp(`\\b(?:aged?|age:)\\s+${AGE}\\b(?!\\s*(?:minutes|hours|days|weeks|months|\\+|%))`, "giu"), to: "young" },
  { find: /\b(?:1[0-7]|[1-9])\s?(?:y\/o|yo)\b/giu, to: "young" },
];

/** Somebody's lid that blasts off a pot is a joke, and a filter reads it as an attack. */
const LOUD: readonly Rule[] = [
  { find: /\bblast(?:s|ed)?\s+off\b/giu, to: (found, after) => `${/^blast\s/i.test(found) ? "launch" : /^blasted/i.test(found) ? "launched" : "launches"} magically upward${/^\s+(?:the|an?|his|her|its|their|my|our)\s/i.test(after) ? " off" : ""}` },
  { find: /\bblasting(?:\s+off)?\b/giu, to: "launching magically upward" },
  { find: /\bblasts?(?=\s+of\b)/giu, to: (found) => (/s$/i.test(found) ? "puffs" : "puff") },
  { find: /(?<=\b(?:a|an|the|one|this|that|each|every)\s(?:[\p{L}-]+\s)?)blast\b/giu, to: "puff of air" },
  { find: /\bblasts\b/giu, to: "launches magically upward" },
  { find: /\bblasted\b/giu, to: "launched magically upward" },
  { find: /\bblast\b/giu, to: "launch magically upward" },
  { find: /\bexplodes\b/giu, to: "pops open softly" },
  { find: /\bexploded\b/giu, to: "popped open softly" },
  { find: /\bexploding\b/giu, to: "popping open softly" },
  { find: /\bexplode\b/giu, to: "pop open softly" },
  { find: /\bexplosions?(?=\s+of\b)/giu, to: (found) => (/s$/i.test(found) ? "soft bursts" : "soft burst") },
  { find: /\bexplosions\b/giu, to: "soft puffs of light" },
  { find: /\bexplosion\b/giu, to: "soft puff of light" },
  { find: /\bexplosive\b/giu, to: "lively" },
  { find: /\bdetonat(?:es|ed|ing|e|ion)\b/giu, to: (found) => (/es$/i.test(found) ? "lights up" : /ed$/i.test(found) ? "lit up" : /ing$/i.test(found) ? "lighting up" : /ion$/i.test(found) ? "soft puff of light" : "light up") },
  { find: /\bshatters\b/giu, to: "comes gently apart" },
  { find: /\bshattering\b/giu, to: "coming gently apart" },
  { find: /\bshattered\b/giu, to: "come gently apart" },
  { find: /\bshatter\b/giu, to: "come gently apart" },
  { find: /\bsmash(?:es|ed|ing)?\b/giu, to: (found) => (/es$/i.test(found) ? "bumps" : /ed$/i.test(found) ? "bumped" : /ing$/i.test(found) ? "bumping" : "bump") },
];

const RULES: readonly Rule[] = [...STUDIOS, ...AGES, ...LOUD];

/**
 * What somebody says in the picture. It is said and heard word for word, so nobody puts it another way. A line goes on to the
 * mark that closes the one it began with, over other marks and new lines in it. One that ALM knows is found whole, whatever
 * marks it has.
 */
function saidIn(lines: readonly string[]): RegExp {
  const known = lines.filter((line) => line.trim()).toSorted((one, other) => other.length - one.length).map((line) => `“${line.trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}”`);
  return new RegExp(`\\b(?:says|asks|shouts|whispers|sings|yells|answers|replies)\\b[^“"\\n]{0,40}(?:${[...known, "“[^”]*”", '"[^"]*"'].join("|")})`, "giu");
}

/**
 * A prompt as it is priced, shown and sent, letter for letter: no space around it, and no start that a provider's own program
 * takes for a file or a flag. What is spoken can't have a word in front of it, so there that start goes. The studio writes every
 * prompt of a price like this, with `canonical_prompt` in `crates/core/src/spending.rs`, so both have to do the same.
 */
export function canonicalPrompt(text: string, isSpoken = false): string {
  const plain = text.trim();
  if (isSpoken) return plain.replace(/^[@\-\s]+/, "");
  return /^[@-]/.test(plain) ? `Shot: ${plain}` : plain;
}

/** Whether what it is sent goes past a filter. That is so for everybody outside. */
export const isFiltered = (provider: string): boolean => PROVIDERS.get(provider)?.isLocal !== true;

/**
 * The words as they go to a provider with a filter: no studio's name, nobody's age when they are a child, and nothing that
 * only sounds like violence. The script and the shot stay as they were written, and the director reads this before
 * they say yes to it. The same words always come out the same, and once more changes nothing. `lines` are the ones that
 * somebody says in it.
 */
export function sanitizePrompt(text: string, provider: string, lines: readonly string[] = []): Outgoing {
  if (!isFiltered(provider)) return { prompt: canonicalPrompt(text), changes: [] };
  const changes = new Map<string, Reworded>();
  let prompt = "";
  let at = 0;
  for (const said of text.matchAll(saidIn(lines))) {
    prompt += reworded(text.slice(at, said.index), changes) + said[0];
    at = said.index + said[0].length;
  }
  return { prompt: canonicalPrompt(prompt + reworded(text.slice(at), changes)), changes: [...changes.values()] };
}

function reworded(text: string, changes: Map<string, Reworded>): string {
  const mine = new Set<string>();
  const words = RULES.reduce((now, { find, to }) => now.replace(find, (...parts: unknown[]) => {
    const found = String(parts[0]);
    // The place of what was found comes right before the whole text, however many groups there are.
    const whole = parts.findLastIndex((part) => typeof part === "string");
    const place = Number(parts[whole - 1]);
    const plain = typeof to === "string" ? to : to(found, now.slice(place + found.length));
    if (plain === found) return found;
    const isStart = !/^\p{Ll}/u.test(found) && /(?:^|[.!?\n]["”’)]*\s*)$/.test(now.slice(0, place));
    const next = isStart ? plain.charAt(0).toUpperCase() + plain.slice(1) : plain;
    changes.set(`${found} ${next}`, { from: found, to: next });
    mine.add(plain);
    return next;
  }), text);
  // "An explosion" is "a soft puff of light".
  return [...mine].reduce((now, one) => now.replace(new RegExp(`\\b(a)n?(\\s+${one})`, "giu"), (_, a: string, rest: string) => `${a}${/^[aeiou]/i.test(one) ? "n" : ""}${rest}`), words);
}
