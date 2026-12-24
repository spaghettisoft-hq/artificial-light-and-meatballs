import type { About, Offer } from "../../../web/src/protocol/splicey.ts";
import type { Names } from "./names.ts";
import type { Screen } from "./screen.ts";

const MOST_OFFERS = 3;
/** A line for the page. `>` alone may still become one, so it isn't shown yet. */
const FOR_THE_PAGE = /^\s*[@>](?:\s|$)/;

/** The words of an answer that the director reads, also while it is still being written. */
export const wordsIn = (text: string): string => text.split("\n").filter((line) => !FOR_THE_PAGE.test(line)).join("\n").replace(/\n{3,}/g, "\n\n").trim();

/**
 * What stands in his bubble. `blocks` is what he said before, between and after his tools, and each takes the place of
 * the one before as soon as it has a word. What he says last has everything the director needs.
 */
export const shownOf = (blocks: readonly string[]): string => blocks.map(wordsIn).findLast(Boolean) ?? "";

/** What he offers and what he talks about, from the last lines of his answer. A name that means nothing is left out. */
export function forThePage(text: string, names: Names, screen: Screen | undefined): { offers: Offer[]; about: About[] } {
  const lines = text.split("\n").filter((line) => FOR_THE_PAGE.test(line)).map((line) => line.trim());
  const offers = lines.filter((line) => line.startsWith(">")).flatMap((line): Offer[] => {
    const words = line.slice(1).trim();
    const [, name = ""] = /[[(](pic\d+)[\])]/.exec(words) ?? [];
    const assetId = names.idOf(name);
    const label = words.replace(/\s*[[(]pic\d+[\])]\s*/, " ").trim();
    return label ? [{ label, ...(assetId && { assetId }) }] : [];
  });
  const about = lines.filter((line) => line.startsWith("@")).flatMap((line) => line.slice(1).split(/[,\s]+/)).filter(Boolean).flatMap((name): About[] => {
    const thing = screen?.find(name);
    const id = names.idOf(name);
    return thing ? [{ name: thing.name }] : id ? [{ id }] : [];
  });
  return { offers: offers.slice(0, MOST_OFFERS), about };
}

