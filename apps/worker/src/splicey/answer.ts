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

type Fields = Record<string, unknown>;
const isFields = (value: unknown): value is Fields => typeof value === "object" && value !== null && !Array.isArray(value);
/** `castId` and `takeIds`, as every card in the catalog names them. The other props are words. */
const HOLDS_IDS = /Ids?$/;
/** A whole card, all its props, or one of them, with a place in a list or without. The card's own key is his, and may look like a short name. */
const IN_A_CARD = /^\/elements\/[^/]+(?:\/(props)(?:\/([^/]+)(?:\/[^/]+)?)?)?$/;

const propsWithIds = (props: Fields, names: Names): Fields => Object.fromEntries(Object.entries(props).map(([key, value]) => [key, HOLDS_IDS.test(key) ? names.long(value) : value]));

/** The same patch with ids in its card's props, or nothing when it is no patch of a card. */
function patchWithIds(patch: unknown, names: Names): Fields | undefined {
  if (!isFields(patch) || (patch.op !== "add" && patch.op !== "replace") || typeof patch.path !== "string") return undefined;
  const { value } = patch;
  const [isInCard, props, prop] = IN_A_CARD.exec(patch.path) ?? [];
  if (!isInCard) return undefined;
  if (prop !== undefined) return HOLDS_IDS.test(prop) ? { ...patch, value: names.long(value) } : undefined;
  if (!isFields(value)) return undefined;
  if (props !== undefined) return { ...patch, value: propsWithIds(value, names) };
  return isFields(value.props) ? { ...patch, value: { ...value, props: propsWithIds(value.props, names) } } : undefined;
}

/** Cards with the ids the page looks things up by. A card is JSON on a line of its own, and he writes short names in it. */
export const withIds = (reply: string, names: Names): string => reply.split("\n").map((line) => {
  if (!line.trimStart().startsWith("{")) return line;
  try {
    const patch = patchWithIds(JSON.parse(line), names);
    return patch ? JSON.stringify(patch) : line;
  } catch {
    // He is still writing it, or it is no card.
    return line;
  }
}).join("\n");
