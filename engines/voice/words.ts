/** A comfortable length to say in one go. The model's own limit is in sounds, and `halve` is for that. */
const MOST = 280;

/** What a performer would say: the line without its stage directions. */
export function spokenWords(line: string): string {
  return line
    .replace(/\([^)]*\)|\[[^\]]*\]/gu, " ")
    .replace(/[*_~`#]+/gu, "")
    .replace(/\s+/gu, " ")
    .trim();
}

/** Whether there is anything in it to say. */
export const isSpoken = (text: string): boolean => /[\p{L}\p{N}]/u.test(text);

/** Whole sentences, gathered into parts the model can hold. */
export function sentences(text: string): string[] {
  const parts: string[] = [];
  for (const sentence of text.match(/[^.!?…]+[.!?…]*["'”’)]*\s*|[.!?…]+\s*/gu) ?? []) {
    for (const piece of cutLong(sentence)) {
      const last = parts.at(-1);
      if (last !== undefined && last.length + piece.length <= MOST) parts[parts.length - 1] = last + piece;
      else parts.push(piece);
    }
  }
  return parts.map((part) => part.trim()).filter(isSpoken);
}

function cutLong(sentence: string): string[] {
  if (sentence.length <= MOST) return [sentence];
  const pieces: string[] = [""];
  for (const word of sentence.split(/(?<=\s)/u)) {
    if ((pieces.at(-1) ?? "").length + word.length > MOST) pieces.push("");
    pieces[pieces.length - 1] += word;
  }
  return pieces;
}

/** Two parts of a text that has more sounds than the model can hold, cut at the space nearest the middle. */
export function halve(text: string): [string, string] {
  const middle = Math.floor(text.length / 2);
  const before = text.lastIndexOf(" ", middle);
  const after = text.indexOf(" ", middle);
  const space = before > 0 && (after < 0 || middle - before <= after - middle) ? before : after;
  const at = space > 0 ? space : middle;
  return [text.slice(0, at).trim(), text.slice(at).trim()];
}

/** Whisper also writes down what isn't speech, such as [BLANK_AUDIO] or (music). */
export const onlyWords = (text: string): string => text.replace(/\[[^\]]*\]|\([^)]*\)|[♪♫]/gu, " ").replace(/\s+/gu, " ").trim();
