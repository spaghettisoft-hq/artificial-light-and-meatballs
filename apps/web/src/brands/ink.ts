type Color = { name: string; hex: string };

/** Six capital digits with their hash, from three digits or six, with or without one. Null for anything else. */
export function readHex(text: string): string | null {
  const digits = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(text.trim())?.[1];
  if (!digits) return null;
  const full = digits.length === 3 ? [...digits].map((digit) => digit + digit).join("") : digits;
  return `#${full.toUpperCase()}`;
}

/** Relative luminance, from 0 for black to 1 for white. */
export function luminance(hex: string): number {
  const value = Number.parseInt(readHex(hex)?.slice(1) ?? "0", 16);
  const [red = 0, green = 0, blue = 0] = [value >> 16, (value >> 8) & 255, value & 255].map((channel) => {
    const part = channel / 255;
    return part <= 0.04045 ? part / 12.92 : ((part + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * red + 0.7152 * green + 0.0722 * blue;
}

/** Black or white ink, whichever reads better on this color. */
export const inkOn = (hex: string): string => (luminance(hex) > 0.18 ? "var(--alm-stage)" : "var(--alm-stage-ink)");

/** The kit's own grounds for its logos: its lightest color, then its darkest. */
export function grounds(colors: readonly Color[]): [light: string, dark: string] {
  const sorted = colors.map(({ hex }) => hex).sort((a, b) => luminance(b) - luminance(a));
  return [sorted[0] ?? "var(--alm-stage-ink)", sorted.at(-1) ?? "var(--alm-stage)"];
}
