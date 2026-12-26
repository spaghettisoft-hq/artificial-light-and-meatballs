/** Every clip here is this long, because that is what a video model makes by default. */
export const CLIP_SECONDS = 5;
/** What the page says a clip costs. `providers/registry.json` has the price. */
const SHOWN = { provider: "fal", clip: "kling/v4/image-to-video", resolution: "1080p" };

type Prices = { providers?: { id?: string; http?: { dialect?: { endpoints?: Record<string, { price?: { rates?: Record<string, number> } }> } } }[] };

/** What a second costs in US dollars, and a clip in cents. It throws when the registry has no such price, so the page is never built with a made-up one. */
export function priceOf(registry: unknown): { perSecond: number; clipCents: number } {
  const provider = (registry as Prices).providers?.find(({ id }) => id === SHOWN.provider);
  const perSecond = provider?.http?.dialect?.endpoints?.[SHOWN.clip]?.price?.rates?.[SHOWN.resolution];
  if (perSecond === undefined) throw new Error(`providers/registry.json has no price for ${SHOWN.clip} at ${SHOWN.resolution}.`);
  // Each clip goes up to a whole cent, as ALM quotes it. `toFixed` takes off what a binary number has too much.
  return { perSecond, clipCents: Math.ceil(Number((perSecond * CLIP_SECONDS * 100).toFixed(6))) };
}

export const usd = (cents: number): string => (cents / 100).toLocaleString("en-US", { style: "currency", currency: "USD" });

export type Bill = { shots: number; straight: { clips: number; cents: number }; rough: { clips: number; cents: number }; times: number };

/**
 * Two ways to buy the same film. Straight to video, every try at a shot is a clip. After a rough cut it is what
 * Production plans at most: one take for each shot, and a second for a quarter of them. `apps/worker/src/shoot/plan.ts`
 * has that rule.
 */
export function billFor(seconds: number, tries: number, clipCents: number): Bill {
  const shots = Math.max(1, Math.round(seconds / CLIP_SECONDS));
  const of = (clips: number) => ({ clips, cents: clips * clipCents });
  const [straight, rough] = [of(shots * tries), of(shots + Math.max(1, Math.floor(shots / 4)))];
  return { shots, straight, rough, times: straight.cents / rough.cents };
}
