/** Two or three letters for a name: WT, ALM, Ho. */
export function lettersOf(name: string): string {
  const words = name.trim().split(/[^\p{L}\p{N}]+|(?<=\p{Ll})(?=\p{Lu})/u).filter(Boolean);
  const [first = "", second] = words;
  if (second) return (first.slice(0, 1) + second.slice(0, 1)).toUpperCase();
  return first.length <= 3 ? first : first.slice(0, 1).toUpperCase() + first.slice(1, 2).toLowerCase();
}

const HUES = 24;

/** One of a circle of colors, worked out from the id. So it is the same on every device, and a new name doesn't change it. */
export function hueOf(id: string): number {
  let sum = 0;
  for (const letter of id) sum = (sum * 31 + (letter.codePointAt(0) ?? 0)) >>> 0;
  return (sum % HUES) * (360 / HUES);
}
