/** The words a camera is described with, and the short name each has on a button. */
type Choice<Id extends string> = { id: Id; name: string; words: string; found: RegExp };

export const FRAMINGS = [
  { id: "wide", name: "Wide", words: "Wide shot", found: /\b(?:extreme(?:ly)? |very )?(?:wide|long|establishing)(?: shot)?\b/i },
  { id: "full", name: "Full", words: "Full shot", found: /\bfull(?:[ -]body)? shot\b/i },
  { id: "medium", name: "Medium", words: "Medium shot", found: /\b(?:(?:medium|mid|cowboy)[ -])?(?:two|three)[ -]shot\b|\b(?:medium|mid|cowboy)[ -]shot\b/i },
  { id: "close", name: "Close", words: "Close-up", found: /\b(?:medium )?close(?:[ -]?up\b| shot\b|(?= on\b))/i },
  { id: "tight", name: "Tight", words: "Tight close-up", found: /\b(?:(?:extreme|tight|big) close[ -]?up|tight shot)\b/i },
] as const satisfies readonly Choice<string>[];

export const ANGLES = [
  { id: "low", name: "Low", words: "low angle", found: /\b(?:from a )?low[ -]angle\b|\bfrom below\b/i },
  { id: "eye", name: "Eye level", words: "eye level", found: /\b(?:at )?eye[ -]level\b/i },
  { id: "high", name: "High", words: "high angle", found: /\b(?:from a )?high[ -]angle\b/i },
  { id: "above", name: "Overhead", words: "overhead", found: /\b(?:from )?(?:directly )?overhead\b|\bfrom above\b|\bbird[’']?s[ -]eye(?: view)?\b/i },
  { id: "shoulder", name: "Shoulder", words: "over the shoulder", found: /\bover[ -](?:the|his|her|their)?[ -]?shoulder\b/i },
] as const satisfies readonly Choice<string>[];

export type Framing = (typeof FRAMINGS)[number]["id"];
export type Angle = (typeof ANGLES)[number]["id"];

/** From the tightest, because "tight close-up" also holds a close-up. */
const framingIn = (text: string) => FRAMINGS.findLast(({ found }) => found.test(text));
const angleIn = (text: string) => ANGLES.find(({ found }) => found.test(text));

export const cameraIn = (text: string): { framing: Framing | undefined; angle: Angle | undefined } => ({ framing: framingIn(text)?.id, angle: angleIn(text)?.id });

/** Puts another framing where the old one stood, and leaves everything else he or the crew wrote. */
export function withFraming(text: string, framing: Framing): string {
  const words = FRAMINGS.find(({ id }) => id === framing)?.words ?? "";
  const old = framingIn(text);
  if (old) return text.replace(old.found, words);
  return text.trim() ? `${words}, ${text.trim().replace(/^[A-Z](?=[a-z])/, (letter) => letter.toLowerCase())}` : words;
}

export function withAngle(text: string, angle: Angle): string {
  const words = ANGLES.find(({ id }) => id === angle)?.words ?? "";
  const old = angleIn(text);
  if (old) return tidy(text.replace(old.found, words));
  const [first = "", ...rest] = text.trim().split(/(?<=\.)\s+/);
  return first ? tidy([`${first.replace(/\.$/, "")}, ${words}${/\.$/.test(first) ? "." : ""}`, ...rest].join(" ")) : tidy(words);
}

const tidy = (text: string): string => text.replace(/^[a-z]/, (letter) => letter.toUpperCase());
