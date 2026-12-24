import type { Kit } from "../../../web/src/kit/kit-of.ts";

/** Written out, these are swearing in any film. */
const STRONG = /(?<![\p{L}])(?:(?:mother)?fuck|(?:bull|horse)?shit|bitch|asshole|cunt|goddamn|dickhead)(?!ake)\p{L}*/giu;
/** Too much only where nobody swears at all. The last ones are words that break off. "Oh, God—" is only somebody interrupted. */
const MILD = /(?<![\p{L}])(?:damn(?:ed|it)?|dammit|crap|pissed|bastards?|arse|badass|jackass|ass|(?:bull|sh|f|motherf)(?=(?:—|–|--|\*))|(?:mother|god)(?=\*))(?!\p{L})/giu;
const BLEEP = /^SOUND:.*\bbleep/i;

/** What a model wrote that this film may not say, so that it can mend it. Words are easy to forget and easy to find. */
export function checkSwearing({ tone: { swearing } }: Pick<Kit, "tone">, lines: readonly { text: string; action?: string | undefined }[]): string | undefined {
  if (swearing !== "none" && swearing !== "bleeped") return undefined;
  const said = lines.map(({ text }) => text).join("\n");
  const found = [...new Set([...said.matchAll(STRONG), ...(swearing === "none" ? said.matchAll(MILD) : [])].map(([word]) => word.toLowerCase()))].map((word) => `“${word}”`);
  if (swearing === "none") {
    if (found.length === 0 && !lines.some(({ action = "" }) => BLEEP.test(action))) return undefined;
    return `${found.length > 0 ? `${found.join(", ")} can't be in it, and no bleep either` : "No bleep can be in it"}: nobody swears in this film. Keep the moment and play it another way`;
  }
  return found.length > 0 ? `${found.join(", ")} is bleeped here, so break the word off, as in “bull—”, and put “SOUND: Bleep.” on a line of its own after it` : undefined;
}
