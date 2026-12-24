import { luminance, readHex } from "../../brands/ink";
import type { DataOf, Section } from "../../protocol";

type Brand = DataOf<"brand">;
export type CardSection = Extract<Section, { type: "card" }>;
export type Style = {
  id: string;
  name: string;
  template: string;
  /** The colors and the face, as slots of the card. */
  look: Record<string, string>;
  logoAssetId?: string;
  /** Words that come with it, for an end card that is already written. */
  words?: string;
  /** A finished picture from the kit, which takes the card's place. */
  assetId?: string;
};

/** Faces that every device and the renderer have. Another one would look different in the finished file. */
const FACES = ["Bebas Neue", "Hubot Sans", "Mona Sans", "JetBrains Mono"];
const LOOK_SLOTS = ["ground", "ink", "accent", "face"];

/** The slots of a template that hold words, the most important first. */
const SLOTS: Record<string, readonly string[]> = {
  title: ["title", "subtitle", "kicker"],
  end: ["title", "tagline", "link"],
  mark: ["title", "subtitle"],
  presents: ["title"],
  "lower-third": ["name", "role"],
  line: ["line", "speaker", "action"],
  scene: ["title", "action"],
  app: ["title", "body", "button", "app", "caption"],
};

export const slotsOf = (template: string): readonly string[] => SLOTS[template] ?? ["title"];

/** Only the words, without what says how they look. */
export const wordsOf = ({ template, text }: Pick<CardSection, "template" | "text">): string[] => slotsOf(template).flatMap((slot) => text[slot] ?? []);

const saturation = (hex: string): number => {
  const value = Number.parseInt(readHex(hex)?.slice(1) ?? "0", 16);
  const parts = [value >> 16, (value >> 8) & 255, value & 255];
  return Math.max(...parts) - Math.min(...parts);
};

/** Every card a kit can make, and the studio's own. */
export function stylesOf(kit: Brand | undefined): Style[] {
  const plain: Style = { id: "plain", name: "Plain", template: "title", look: {} };
  if (!kit) return [plain, { id: "presents", name: "Presents", template: "presents", look: {} }];
  const face = kit.fonts.find((font) => FACES.includes(font));
  const colors = kit.colors.flatMap(({ name, hex }) => ({ name, hex: readHex(hex) ?? "" })).filter(({ hex }) => hex);
  const byLight = colors.toSorted((a, b) => luminance(a.hex) - luminance(b.hex));
  const [dark, light] = [byLight[0], byLight.at(-1)];
  // A kit lists its colors by importance.
  const vivid = colors.find((color) => color !== dark && color !== light && saturation(color.hex) > 60);
  if (!dark || !light || dark === light) return [plain];
  const lookOn = (ground: string): Record<string, string> => ({
    ground,
    ink: luminance(ground) > 0.3 ? dark.hex : light.hex,
    accent: (vivid && vivid.hex !== ground ? vivid : luminance(ground) > 0.3 ? dark : light).hex,
    ...(face && { face }),
  });
  const grounds = [dark, light, ...(vivid ? [vivid] : [])];
  const titles = grounds.map(({ name, hex }): Style => ({ id: `title-${hex}`, name, template: "title", look: lookOn(hex) }));
  const marks = kit.logoAssetIds.slice(0, 2).map((logoAssetId, index): Style => ({
    id: `mark-${logoAssetId}`,
    name: index ? "Logo, reversed" : "Logo",
    template: "mark",
    // A kit lists its master mark first and the one for dark grounds after it.
    look: lookOn(index ? dark.hex : light.hex),
    logoAssetId,
  }));
  const ends = kit.endCards.map((card, index): Style =>
    "text" in card
      ? { id: `end-${index}`, name: "End card", template: "end", look: lookOn(dark.hex), words: card.text }
      : { id: `end-${index}`, name: "End card", template: "end", look: {}, assetId: card.assetId },
  );
  return [plain, ...titles, ...marks, ...ends];
}

/** Words that this style has no line for wait here, and are not on the card. */
const SPARE = "spare-";
const sparesOf = ({ text }: Pick<CardSection, "text">): string[] => Object.keys(text).filter((slot) => slot.startsWith(SPARE)).sort().flatMap((slot) => text[slot] ?? []);

/** The same words in another style. Written cards bring theirs only when there is nothing to lose. */
export function dress(card: CardSection, style: Style): CardSection {
  const words = [...wordsOf(card), ...sparesOf(card)];
  const said = words.some((word) => word.trim()) || !style.words ? words : [style.words];
  const slots = slotsOf(style.template);
  const text = Object.fromEntries(slots.flatMap((slot, index) => (said[index] !== undefined ? [[slot, said[index]]] : [])));
  const spares = Object.fromEntries(said.slice(slots.length).map((line, index) => [`${SPARE}${index}`, line]));
  const { logoAssetId: _logo, ...rest } = card;
  return { ...rest, template: style.template, text: { ...text, ...spares, ...style.look }, ...(style.logoAssetId && { logoAssetId: style.logoAssetId }) };
}

export const isWearing = (card: CardSection, style: Style): boolean =>
  card.template === style.template && card.logoAssetId === style.logoAssetId && LOOK_SLOTS.every((slot) => card.text[slot] === style.look[slot]) && !style.words && !style.assetId;

/** Words the brand never uses, as they stand on the card. */
export function bannedIn(words: readonly string[], banned: readonly string[]): string[] {
  const all = words.join(" ").toLowerCase();
  return banned.filter((word) => word.trim() && new RegExp(`(^|[^\\p{L}\\p{N}])${escaped(word.trim().toLowerCase())}($|[^\\p{L}\\p{N}])`, "u").test(all));
}

const escaped = (word: string): string => word.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
