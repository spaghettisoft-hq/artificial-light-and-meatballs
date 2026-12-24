import type { Product } from "./products";

const KNOWN = ["look", "product", "humor", "voice"] as const;
/** What a writer can be told about a product. */
export type KitText = (typeof KNOWN)[number];

const WORDS: Record<KitText, (it: string) => string> = {
  look: (it) => `how ${it} looks`,
  product: (it) => `what ${it} is`,
  humor: () => "what’s funny here",
  voice: (it) => `how ${it} talks`,
};

/** "a, b and c", with another word before the last one. */
function listed(all: readonly string[], last: "and" | "or"): string {
  return all.length < 2 ? all.join("") : `${all.slice(0, -1).join(", ")} ${last} ${all.at(-1)}`;
}

/** What the writers know about a product and what nobody has told them, or undefined when they know it all. */
export function kitGaps({ name, kit: { data } }: Product): { words: string; first: KitText } | undefined {
  const isMissing = (each: KitText) => !data[each]?.trim();
  const missing = KNOWN.filter(isMissing);
  const [first] = missing;
  if (!first) return undefined;
  // It has its name once, and is "it" from there on.
  let isNamed = false;
  const say = (each: KitText) => {
    const text = WORDS[each](isNamed ? "it" : name);
    if (each !== "humor") isNamed = true;
    return text;
  };
  const has = KNOWN.filter((each) => !isMissing(each)).map(say);
  const not = listed(missing.map(say), "or");
  return { words: has.length > 0 ? `The writers know ${listed(has, "and")}. Nobody has told them ${not}.` : `Nobody has told the writers ${not}.`, first };
}
