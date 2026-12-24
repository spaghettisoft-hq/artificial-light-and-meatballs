import type { Said } from "../cards/listen";
import { withPictures } from "../cards/changes";
import { type Answer, type CardNote, type Kind, THEM } from "../cards/note";
import type { DataOf } from "../protocol";

/* What he says about somebody new, and what comes of it. `agents/card.md` describes the answer under "Somebody new". */

type Words = Pick<DataOf<"character">, "name" | "description" | "wardrobe" | "backstory" | "speechStyle">;
export type PersonChanges = { kinds: Kind[]; isUnclear: boolean; picture?: string; name?: string; who?: string; talks?: string; voice?: { voice: string; speed: number }; /** What he means by a picture he put here, by its number. */ likes: { number?: number; what: string }[] };

const FORM = /^(picture|name|who|talks|voice|like)(?: ([^:]+))? *: *(.+)$/i;

export function personChanges(answer: string): PersonChanges {
  const [first = "", ...rest] = answer.split("\n").map((line) => line.trim()).filter(Boolean);
  const said = new Set(first.toLowerCase().split(/[^a-z]+/));
  const changes: PersonChanges = { kinds: [], isUnclear: said.has("unclear"), likes: [] };
  if (changes.isUnclear || said.has("none")) return changes;
  for (const line of rest) {
    const [, what = "", which, text = ""] = FORM.exec(line) ?? [];
    const kind = what.toLowerCase();
    if (kind === "voice") {
      const [voice = "", speed] = text.split(",").map((part) => part.trim());
      changes.voice = { voice, speed: Math.min(1.5, Math.max(0.6, Number(speed) || 1)) };
    } else if (kind === "like") changes.likes.push({ ...(Number(which) > 0 && { number: Number(which) }), what: /^(them|him|her)\b/i.test(text) ? THEM : text.trim() });
    else if (kind) changes[kind as "picture" | "name" | "who" | "talks"] = text.trim();
  }
  if (changes.name || changes.who || changes.talks) changes.kinds.push("words");
  if (changes.picture || changes.likes.length > 0) changes.kinds.push("picture");
  if (changes.voice) changes.kinds.push("voice");
  // It named a change and wrote none that can be read.
  if (changes.kinds.length === 0) changes.isUnclear = true;
  return changes;
}

/**
 * The same by the pictures he has put here so far. Without a number it is about those he said nothing of yet, so
 * "this is him" stays with the first one when he then says "a jacket like this" to the second.
 */
export function likesOf(likes: PersonChanges["likes"], { pictures = [], answers = [] }: Pick<CardNote, "pictures" | "answers">): NonNullable<Answer["like"]> {
  const known = new Set(answers.flatMap(({ like = [] }) => like.map(({ id }) => id)));
  const fresh = pictures.filter(({ id }) => !known.has(id));
  const meant = (number: number | undefined) => (number ? pictures.slice(number - 1, number) : fresh.length > 0 ? fresh : pictures);
  return likes.flatMap(({ number, what }) => (pictures.length === 0 ? [{ what }] : meant(number).map(({ id }) => ({ id, what }))));
}

type Looks = { description: string; wardrobe: string };
const wordsOf = ({ description, wardrobe }: Looks): string => [description, wardrobe].filter(Boolean).join(" ") || "nothing is written down";

/** What the crew is asked about somebody new. `looks` are the words of each version, and `at` is the one he looks at. */
export function askAboutPerson({ name, backstory, speechStyle }: Words, looks: readonly Looks[], at: number, voice: string, scenes: readonly string[], limits: readonly string[], { said, before, marks, pictures }: Said): string {
  const about = [
    "Somebody new. This isn’t about a scene.",
    `Name: ${name}`, backstory && `Who: ${backstory}`, speechStyle && `Talks: ${speechStyle}`, voice && `Voice: ${voice}`,
    ...looks.map((each, index) => `Version ${index + 1}${index === at ? ", which they look at" : ""}: ${wordsOf(each)}`),
    ...(scenes.length > 0 ? [`Is in: ${scenes.map((title) => `“${title}”`).join(", ")}`] : []),
    ...limits,
    ...before.map((each) => `What you answered to “${each.trim()}” isn't in it yet, and counts.`),
  ];
  const drawn = marks.map((mark) => `While they said it they drew mark ${mark.number} on the picture: ${mark.what}.`);
  return `${about.filter(Boolean).join("\n")}\n\n${[`The director says: “${said.trim()}”`, ...drawn, ...withPictures(pictures)].join("\n")}`;
}
