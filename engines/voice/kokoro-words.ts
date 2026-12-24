// How Kokoro wants its text and its phonemes. Kokoro learned from text that was prepared this way, so a change here
// changes how it speaks.
//
// Adapted from `phonemize.js` in kokoro-js 1.2.1 (https://github.com/hexgrad/kokoro), by hexgrad and Xenova, under
// the Apache License 2.0 (https://www.apache.org/licenses/LICENSE-2.0). Changed for ALM: rewritten in TypeScript, and
// it asks a phonemizer in another process.
import type { Phonemizer } from "./phonemes.ts";

/** The sounds of a text. The first letter of a voice says which English it speaks: `a` is American, `b` British. */
export async function kokoroPhonemes(text: string, voice: string, phonemizer: Phonemizer): Promise<string> {
  const isAmerican = voice.startsWith("a");
  const phonemes = (await phonemizer.withMarks(prepare(text), isAmerican ? "en-us" : "en"))
    // "Kokoro" itself.
    .replace(/kəkˈoːɹoʊ/g, "kˈoʊkəɹoʊ")
    .replace(/kəkˈɔːɹəʊ/g, "kˈəʊkəɹəʊ")
    .replace(/ʲ/g, "j")
    .replace(/r/g, "ɹ")
    .replace(/x/g, "k")
    .replace(/ɬ/g, "l")
    .replace(/(?<=[a-zɹː])(?=hˈʌndɹɪd)/g, " ")
    .replace(/ z(?=[;:,.!?¡¿—…"«»“” ]|$)/g, "z");
  return (isAmerican ? phonemes.replace(/(?<=nˈaɪn)ti(?!ː)/g, "di") : phonemes).trim();
}

/** Writes out what eSpeak would say wrong: titles, years, times, money and decimals. */
export function prepare(text: string): string {
  return text
    .replace(/[‘’]/g, "'")
    .replace(/«/g, "“")
    .replace(/»/g, "”")
    .replace(/[“”]/g, '"')
    .replace(/\(/g, "«")
    .replace(/\)/g, "»")
    .replace(/、/g, ", ")
    .replace(/。/g, ". ")
    .replace(/！/g, "! ")
    .replace(/，/g, ", ")
    .replace(/：/g, ": ")
    .replace(/；/g, "; ")
    .replace(/？/g, "? ")
    .replace(/[^\S \n]/g, " ")
    .replace(/  +/, " ")
    .replace(/(?<=\n) +(?=\n)/g, "")
    .replace(/\bD[Rr]\.(?= [A-Z])/g, "Doctor")
    .replace(/\b(?:Mr\.|MR\.(?= [A-Z]))/g, "Mister")
    .replace(/\b(?:Ms\.|MS\.(?= [A-Z]))/g, "Miss")
    .replace(/\b(?:Mrs\.|MRS\.(?= [A-Z]))/g, "Mrs")
    .replace(/\betc\.(?! [A-Z])/gi, "etc")
    .replace(/\b(y)eah?\b/gi, "$1e'a")
    .replace(/\d*\.\d+|\b\d{4}s?\b|(?<!:)\b(?:[1-9]|1[0-2]):[0-5]\d\b(?!:)/g, yearOrTime)
    .replace(/(?<=\d),(?=\d)/g, "")
    .replace(/[$£]\d+(?:\.\d+)?(?: hundred| thousand| (?:[bm]|tr)illion)*\b|[$£]\d+\.\d\d?\b/gi, money)
    .replace(/\d*\.\d+/g, decimal)
    .replace(/(?<=\d)-(?=\d)/g, " to ")
    .replace(/(?<=\d)S/g, " S")
    .replace(/(?<=[BCDFGHJ-NP-TV-Z])'?s\b/g, "'S")
    .replace(/(?<=X')S\b/g, "s")
    .replace(/(?:[A-Za-z]\.){2,} [a-z]/g, (letters) => letters.replace(/\./g, "-"))
    .replace(/(?<=[A-Z])\.(?=[A-Z])/gi, "-")
    .trim();
}

function yearOrTime(match: string): string {
  if (match.includes(".")) return match;
  if (match.includes(":")) {
    const [hour = 0, minute = 0] = match.split(":").map(Number);
    if (minute === 0) return `${hour} o'clock`;
    return minute < 10 ? `${hour} oh ${minute}` : `${hour} ${minute}`;
  }
  const year = Number.parseInt(match.slice(0, 4), 10);
  if (year < 1100 || year % 1000 < 10) return match;
  const century = match.slice(0, 2);
  const rest = Number.parseInt(match.slice(2, 4), 10);
  const plural = match.endsWith("s") ? "s" : "";
  if (year % 1000 >= 100) {
    if (rest === 0) return `${century} hundred${plural}`;
    if (rest < 10) return `${century} oh ${rest}${plural}`;
  }
  return `${century} ${rest}${plural}`;
}

function money(match: string): string {
  const isDollar = match.startsWith("$");
  const unit = isDollar ? "dollar" : "pound";
  const amount = match.slice(1);
  // Such as "3 million".
  if (Number.isNaN(Number(amount))) return `${amount} ${unit}s`;
  const [whole = "", part] = amount.split(".");
  const start = `${whole} ${unit}${whole === "1" ? "" : "s"}`;
  if (part === undefined) return start;
  const small = Number.parseInt(part.padEnd(2, "0"), 10);
  const coins = isDollar ? (small === 1 ? "cent" : "cents") : small === 1 ? "penny" : "pence";
  return `${start} and ${small} ${coins}`;
}

function decimal(match: string): string {
  const [whole, part = ""] = match.split(".");
  return `${whole} point ${part.split("").join(" ")}`;
}
