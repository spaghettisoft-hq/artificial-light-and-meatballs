import { type Unit, unitOf } from "./providers";

/** Spending is an integer count of hundredths, of a credit or of a dollar. */
export const CREDIT = 100;

/** "42 credits", "0.5 credits", "1 credit" */
export function credits(centicredits: number): string {
  const amount = centicredits / CREDIT;
  return `${amount.toLocaleString("en-US", { maximumFractionDigits: 2 })} ${amount === 1 ? "credit" : "credits"}`;
}

/** "$1.23", or the same amount in credits. */
export function money(unit: Unit, hundredths: number): string {
  if (unit === "credits") return credits(hundredths);
  const amount = (hundredths / 100).toLocaleString("en-US", unit === "usd" ? { minimumFractionDigits: 2, maximumFractionDigits: 2 } : { maximumFractionDigits: 2 });
  return unit === "usd" ? `$${amount}` : amount;
}

/** An amount at a provider, in what that one counts in. */
export const priceAt = (provider: string, hundredths: number): string => money(unitOf(provider), hundredths);

/** The one way to add up amounts of several providers. Credits and dollars come out apart, because nobody knows a rate between them. */
export function sumByUnit(amounts: Iterable<{ provider: string; hundredths: number }>): Map<Unit, number> {
  const sums = new Map<Unit, number>();
  for (const { provider, hundredths } of amounts) {
    const unit = unitOf(provider);
    sums.set(unit, (sums.get(unit) ?? 0) + hundredths);
  }
  return sums;
}

/** "5 credits", or "5 credits and $1.23". */
export const inWords = (sums: ReadonlyMap<Unit, number>): string => [...sums].map(([unit, hundredths]) => money(unit, hundredths)).join(" and ");
