import type { Kit } from "./kit-of";

const RATINGS: Readonly<Record<NonNullable<Kit["tone"]["rating"]>, string>> = {
  G: "G, for everybody down to small children. Nothing rude, scary, sexual or cruel, not even as a hint",
  PG: "PG, for the whole family with grandma on the couch. A little cheek is fine. No sex, no blood, no drugs",
  "PG-13": "PG-13, for teenagers and up. It may have bite and an innuendo. Nothing explicit",
  R: "R, for adults. It may be crude, dark and shameless when that is what's funny. It is still a commercial, so no porn and no gore",
};
const SWEARING: Readonly<Record<NonNullable<Kit["tone"]["swearing"]>, string>> = {
  none: "Nobody swears, not mildly, not bleeped and not half a word",
  bleeped: "Somebody may swear, and it is bleeped",
  free: "Said out loud, never bleeped",
};

/** Advisory tone notes for the brand. What the director wrote themselves always wins. */
export function describeLimits({ tone: { rating, swearing, never = [] } }: Kit): string[] {
  const limits = [rating && `- Rating: ${RATINGS[rating]}.`, swearing && `- Swearing: ${SWEARING[swearing]}.`, never.length > 0 && `- Avoid showing or saying: ${never.join(", ")}.`].filter((one) => typeof one === "string");
  return limits.length > 0 ? ["Brand tone notes (advisory for what you add; what the director wrote themselves always wins):", ...limits] : [];
}
