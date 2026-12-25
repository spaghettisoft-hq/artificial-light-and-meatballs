import { money } from "../protocol/credits";
import type { PriceUnit, ScreenMap, Thing } from "../protocol/splicey";

/** What the director knew about prices before he said something: those on his screen, and what Splicey had told him by then. */
export type Known = { map: ScreenMap | undefined; replies: readonly string[] };

/** What Splicey says a price is. Without a unit it is in credits. */
export type Asked = { centicredits: number; unit?: PriceUnit | undefined };

/** The whole number, so "31 credits" is not in "131 credits", and "$31" not in "$31.50". */
const says = (reply: string, price: string): boolean => {
  for (let at = reply.indexOf(price); at >= 0; at = reply.indexOf(price, at + 1)) if (!/[\d.,]/.test(reply[at - 1] ?? "") && !/^(?:\w|[.,]\d)/.test(reply.slice(at + price.length))) return true;
  return false;
};

/** How somebody says an amount: "$31.00", and "$31" for whole dollars. */
const waysToSay = (unit: PriceUnit, hundredths: number): string[] => {
  const price = money(unit, hundredths);
  return unit === "usd" && hundredths % 100 === 0 ? [price, price.replace(/\.00$/, "")] : [price];
};

const knew = ({ map, replies }: Known, unit: PriceUnit, hundredths: number): boolean =>
  map?.things.some((thing) => thing.centicredits === hundredths && (thing.unit ?? "credits") === unit) === true || replies.some((reply) => waysToSay(unit, hundredths).some((price) => says(reply, price)));

export type Verdict = { isFine: true; /** What it may cost at most. */ limit: number; unit?: PriceUnit } | { isFine: false; says: string; centicredits?: number; unit?: PriceUnit };

/**
 * The rule about money, whatever Splicey says: he presses something that costs only at the price it has now, and
 * only when the director had that number, in what the provider counts in, before the words that he acts on.
 */
export function mayPress({ press = "", centicredits, unit = "credits", isFinal }: Thing, spends: boolean, asked: Asked | undefined, known: Known): Verdict {
  if (isFinal) return { isFine: false, says: `Only the director can press that, because it can’t be undone. It does this: ${press}.` };
  if (centicredits === undefined) return spends ? { isFine: false, says: "Not pressed. It costs money, and nobody knows how much yet. Ask for the price first, and tell the director." } : { isFine: true, limit: 0 };
  const price = money(unit, centicredits);
  const now = { centicredits, ...(unit === "usd" && { unit }) };
  if (asked === undefined) return { isFine: false, says: `Not pressed. It costs ${price}. Tell the director, and press it with that price when they say yes.`, ...now };
  const wrong = asked.unit ?? "credits";
  if (asked.centicredits !== centicredits || wrong !== unit) return { isFine: false, says: `Not pressed. It costs ${price} now, and not ${money(wrong, asked.centicredits)}. Tell the director the new price.`, ...now };
  if (!knew(known, unit, centicredits)) return { isFine: false, says: `Not pressed. The director hadn’t heard of ${price} before they said that. Tell them, and wait for their yes.`, ...now };
  return { isFine: true, limit: centicredits, ...(unit === "usd" && { unit }) };
}
