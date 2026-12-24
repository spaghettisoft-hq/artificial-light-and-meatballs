import { credits } from "../protocol/credits";
import type { ScreenMap, Thing } from "../protocol/splicey";

/** What the director knew about prices before he said something: those on his screen, and what Splicey had told him by then. */
export type Known = { map: ScreenMap | undefined; replies: readonly string[] };

/** The whole number, so "31 credits" is not in "131 credits". */
const says = (reply: string, price: string): boolean => {
  for (let at = reply.indexOf(price); at >= 0; at = reply.indexOf(price, at + 1)) if (!/[\d.,]/.test(reply[at - 1] ?? "") && !/\w/.test(reply[at + price.length] ?? "")) return true;
  return false;
};

const knew = ({ map, replies }: Known, centicredits: number): boolean => map?.things.some((thing) => thing.centicredits === centicredits) === true || replies.some((reply) => says(reply, credits(centicredits)));

export type Verdict = { isFine: true; /** What it may cost at most. */ limit: number } | { isFine: false; says: string; centicredits?: number };

/**
 * The rule about money, whatever Splicey says: he presses something that costs only at the price it has now, and
 * only when the director had that number before the words that he acts on.
 */
export function mayPress({ press = "", centicredits, isFinal }: Thing, spends: boolean, asked: number | undefined, known: Known): Verdict {
  if (isFinal) return { isFine: false, says: `Only the director can press that, because it can’t be undone. It does this: ${press}.` };
  if (centicredits === undefined) return spends ? { isFine: false, says: "Not pressed. It costs credits, and nobody knows how much yet. Ask for the price first, and tell the director." } : { isFine: true, limit: 0 };
  const price = credits(centicredits);
  if (asked === undefined) return { isFine: false, says: `Not pressed. It costs ${price}. Tell the director, and press it with that price when they say yes.`, centicredits };
  if (asked !== centicredits) return { isFine: false, says: `Not pressed. It costs ${price} now, and not ${credits(asked)}. Tell the director the new price.`, centicredits };
  if (!knew(known, centicredits)) return { isFine: false, says: `Not pressed. The director hadn’t heard of ${price} before they said that. Tell them, and wait for their yes.`, centicredits };
  return { isFine: true, limit: centicredits };
}
