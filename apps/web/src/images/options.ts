import { type Design, DESIGNS } from "../player/cards/design";
import { contrast, readTones, WHOLE } from "../player/cards/tones";
import { PLAIN } from "../theme/paints";
import { type Colors, schemesFrom } from "./colors";
import { cropAround, interestOf, pictureShape, type Size } from "./sizes";
import type { Face, Mark, Picture, Version } from "./version";
import type { Words } from "./words";

/** Everything there is to make a picture from. All of it is already his. */
export type Ingredients = {
  words: Words;
  picture?: Picture | undefined;
  /** Colors found in the picture. A kit's own colors come first. */
  found?: readonly string[] | undefined;
  kit?: { colors: readonly string[]; claims: readonly string[] } | undefined;
  marks: readonly Mark[];
  /** The first is for headlines. A second one, if there is one, sets the quieter layouts. */
  faces: readonly Face[];
  size: Size;
};

export const schemesOf = ({ kit, found }: Pick<Ingredients, "kit" | "found">): Colors[] => schemesFrom(kit && kit.colors.length > 1 ? kit.colors : (found ?? PLAIN));

/** The mark that stands out most on this color. None at all is better than one nobody can see. */
export function markFor(marks: readonly Mark[], ground: string): Mark | undefined {
  const [found] = marks.toSorted((a, b) => (b.ink ? contrast(b.ink, ground) : 1.6) - (a.ink ? contrast(a.ink, ground) : 1.6));
  return found && (!found.ink || contrast(found.ink, ground) >= 1.6) ? found : undefined;
}

export const cropFor = (picture: Picture | undefined, design: Design, size: Size): Version["crop"] => {
  const tones = readTones(picture?.tones);
  return tones ? cropAround(interestOf(tones), tones.ratio, pictureShape(design, size)) : WHOLE;
};

/** One of each design, each in the colors that suit it. The first is the one to beat. */
export function optionsFrom(ingredients: Ingredients): Version[] {
  const { words, picture, kit, marks, faces, size } = ingredients;
  const [night, day, loud = night, second = loud] = schemesOf(ingredients);
  if (!night || !day || !loud || !second) return [];
  const paints: Record<Design, Colors> = { full: night, half: loud, big: second === loud ? day : second, framed: day, duo: night };
  // An approved claim fills in for the second line until he writes one.
  const line = words.line || (kit?.claims[0] ?? "");
  const order: readonly Design[] = picture ? DESIGNS : ["big", "full", "framed", "duo", "half"];
  return order.map((design): Version => {
    const colors = paints[design];
    // With no picture, half of it is the accent, and that is where the mark goes.
    const mark = markFor(marks, design === "half" && !picture ? colors.accent : colors.ground);
    const face = design === "framed" || design === "half" ? (faces[1] ?? faces[0]) : faces[0];
    return {
      design,
      words: { ...words, line },
      colors,
      crop: cropFor(picture, design, size),
      inks: {},
      places: {},
      ...(picture && { picture }),
      ...(mark && { mark }),
      ...(face && { face }),
      width: size.width,
      height: size.height,
    };
  });
}
