import type { ProviderEntry } from "./types.ts";

/** What a call used, as the provider counts it. `cost` is in dollars, from one that says it outright. */
export type Usage = {
  /** Read in full. What came out of a cache, or was put in one, is apart. */
  input?: number | undefined;
  cached?: number | undefined;
  written?: number | undefined;
  /** Everything it wrote, also what it only thought. */
  output?: number | undefined;
  cost?: number | undefined;
};

type Prices = NonNullable<ProviderEntry["billing"]["prices"]>[string];

const MILLION = 1_000_000;
/** No current model counts a picture as more. */
const PICTURE_TOKENS = 10_000;
/** What a provider puts around a question. */
const WRAPPING_TOKENS = 1_000;

/** Up, to a whole hundredth. Something that cost less than one still counts as one. */
const toHundredths = (dollars: number): number => Math.max(1, Math.ceil(Number((dollars * 100).toFixed(6))));

/** Whether there is enough here to say what it cost. */
export const isCounted = ({ input, output, cost }: Usage): boolean => cost !== undefined || (input !== undefined && output !== undefined);

/** The most that a question can cost. No token is shorter than a byte, so it can't have more tokens than bytes. */
export function mostItCosts(prices: Prices, { text, pictures, mostOutput }: { text: string; pictures: number; mostOutput: number }): number {
  const input = Buffer.byteLength(text) + pictures * PICTURE_TOKENS + WRAPPING_TOKENS;
  const rates = ratesFor(prices, input);
  const dearest = Math.max(rates.input, rates.written ?? 0);
  return toHundredths((input * dearest + mostOutput * rates.output) / MILLION);
}

/** What a call cost, or nothing when nobody can say. */
export function whatItCost(prices: Prices, usage: Usage): number | undefined {
  if (!isCounted(usage)) return undefined;
  const { input = 0, cached = 0, written = 0, output = 0, cost } = usage;
  // Nothing is nothing, when the provider says so itself.
  if (cost !== undefined) return cost === 0 ? 0 : toHundredths(cost);
  const rates = ratesFor(prices, input + cached + written);
  return toHundredths((input * rates.input + cached * (rates.cached ?? rates.input) + written * (rates.written ?? rates.input) + output * rates.output) / MILLION);
}

/** Past a certain length all of a question costs more, and its answer too. */
const ratesFor = ({ long, ...rates }: Prices, input: number): Omit<Prices, "long"> => (long && input >= long.from ? long : rates);
