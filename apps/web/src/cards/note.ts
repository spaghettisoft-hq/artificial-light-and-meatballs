import * as z from "zod/mini";

/**
 * What he says and draws about one scene. Words and marks share one clock, `clock()`, so what he said while
 * he drew stays with it. Milliseconds since 1970, but steady within a page, and it goes on after a reload.
 */
export const clock = (timeStamp = performance.now()): number => performance.timeOrigin + timeStamp;

const heard = z.object({
  /** The same each time this phrase arrives, so it is here once. */
  id: z.string(),
  text: z.string(),
  /** It can begin a little before his first word. */
  from: z.number(),
  to: z.number(),
  /** When he said which part of it, if he paused in there: `Times` in `memo/spoken.ts`. The worker reads this file too, so it imports none of the page. */
  times: z.optional(z.array(z.tuple([z.number(), z.number(), z.number()]))),
});
/** Parts of the picture from its left and its top, so a mark fits it at any size. */
const point = z.tuple([z.number(), z.number()]);
const mark = z.object({
  id: z.string(),
  at: z.number(),
  shape: z.enum(["circle", "arrow", "scribble"]),
  /** What it lies on: the inside of a circle, or the tip of an arrow. */
  box: z.object({ x: z.number(), y: z.number(), w: z.number(), h: z.number() }),
  points: z.array(point),
});
/** A picture he put with what he says. It has no `assetId` until the studio has the file. */
const picture = z.object({ id: z.string(), at: z.number(), assetId: z.optional(z.string()) });
/** What he means by a picture, such as "the jacket". Without `id` there was none yet. */
const like = z.object({ id: z.optional(z.string()), what: z.string() });
const kinds = z.array(z.enum(["words", "picture", "voice"]));
/** Scenes he called Ready that keep an older voice of somebody, until he says otherwise. */
const kept = z.object({ who: z.array(z.string()), sceneIds: z.array(z.string()), changeId: z.string() });
export type Kept = z.infer<typeof kept>;

/** What the crew made of something he said. */
const answer = z.object({
  /** The phrases it is about. */
  ids: z.array(z.string()),
  kinds,
  isUnclear: z.boolean(),
  /** In one short sentence, what has to be seen. */
  seen: z.optional(z.string()),
  /** Why there is no answer. */
  why: z.optional(z.string()),
  /** What it changed beyond this scene. */
  told: z.optional(z.string()),
  like: z.optional(z.array(like)),
  kept: z.optional(kept),
  /** He pressed to change those too, and their voices are being made. */
  isChangingThere: z.optional(z.boolean()),
  /** The changes in the script that came of it, oldest first. */
  changeIds: z.array(z.string()),
});
/** Lines as they were before he said anything, by the line's id and its field, such as "{id}:line". */
const was = z.record(z.string(), z.string());

export const cardNote = z.object({
  /** The take he drew on. On another picture the marks would lie on something else. */
  takeId: z.optional(z.string()),
  heard: z.array(heard),
  marks: z.array(mark),
  pictures: z.optional(z.array(picture)),
  answers: z.optional(z.array(answer)),
  was: z.optional(was),
  /** He has gone on, and what becomes of the scene waits for an answer. `lit` is whatever that says. */
  left: z.optional(z.enum(["lit", "ready", "again"])),
  /** It is dealt with: `yes`, or the id of the drawing's job. The note goes once that is safe. */
  sent: z.optional(z.string()),
  /** It came back to him, because nobody could tell what he wanted. */
  isBack: z.optional(z.boolean()),
  /** Or because it couldn't be made, and this says why. */
  why: z.optional(z.string()),
});

export type Heard = z.infer<typeof heard>;
export type Point = z.infer<typeof point>;
export type Mark = z.infer<typeof mark>;
export type Picture = z.infer<typeof picture>;
export type CardNote = z.infer<typeof cardNote>;
export type Answer = z.infer<typeof answer>;
export type Kind = Answer["kinds"][number];

/** What goes along with a drawing and stays with it: his numbered sentences, and the marks he made on the picture before. */
export const wish = z.object({
  /** `isHeard` is one about the words or a voice. It says nothing to whoever draws. */
  sentences: z.array(z.object({ text: z.string(), marks: z.array(z.number()), isHeard: z.optional(z.boolean()) })),
  marks: z.array(mark),
  /** Pictures he put with it, in their order. `what` is the one thing that comes from it. Without, it is who somebody new is, or in a scene whatever he said. */
  pictures: z.optional(z.array(z.object({ assetId: z.string(), what: z.optional(z.string()) }))),
  /** The same in short, as the crew understood it. It knows what "same here" means. */
  seen: z.optional(z.array(z.string())),
  was: z.optional(was),
});
export type Wish = z.infer<typeof wish>;

/** For `sent`, when he said yes to the scene. */
export const YES = "yes";
export const EMPTY: CardNote = { heard: [], marks: [] };

/** He said, drew or put something here. */
export const hasSaid = ({ heard: phrases, marks, pictures = [] }: Pick<CardNote, "heard" | "marks" | "pictures">): boolean => phrases.length + marks.length + pictures.length > 0;
/** The same of what goes along with a drawing. */
export const isWish = ({ sentences, marks, pictures = [] }: Wish): boolean => sentences.length + marks.length + pictures.length > 0;
/** When he did the last of it. Zero for nothing. */
export const lastSaid = ({ heard: phrases, marks, pictures = [] }: CardNote): number => Math.max(phrases.at(-1)?.to ?? 0, marks.at(-1)?.at ?? 0, pictures.at(-1)?.at ?? 0);
/** One of his pictures isn't in the studio yet, so nothing can be drawn from it. */
export const isBringing = ({ pictures = [] }: CardNote): boolean => pictures.some(({ assetId }) => !assetId);

/** `marks` are the numbers of those he drew while he said this, and `of` is the phrase it is from. */
export type Sentence = { text: string; from: number; to: number; marks: number[]; of: string };

/** He often draws first and then says what it is about. */
const BEFORE_MS = 3000;

/** A phrase or a mark that is here already gets its newest version. Both stay in the order they happened. */
export const withHeard = (note: CardNote, one: Heard): CardNote => ({ ...note, heard: put(note.heard, one).sort((a, b) => a.from - b.from) });
export const withMark = (note: CardNote, one: Mark): CardNote => ({ ...note, marks: put(note.marks, one).sort((a, b) => a.at - b.at) });

const put = <T extends { id: string }>(all: readonly T[], one: T): T[] => (all.some(({ id }) => id === one.id) ? all.map((each) => (each.id === one.id ? one : each)) : [...all, one]);

/**
 * His sentences, each with the marks that belong to it. A mark goes with the sentence he was in when the pen
 * came down. Between two it goes with the next, unless that is a while away. This is Hex Annotate's idea.
 */
export function sentencesOf({ heard: phrases, marks }: CardNote): Sentence[] {
  const all = phrases.flatMap(sentencesIn);
  let last = 0;
  marks.forEach(({ at }, index) => {
    const found = sentenceAt(all, at);
    if (found === undefined) return;
    // The times within a phrase are a guess. The order he drew in is not.
    last = Math.max(last, found);
    all[last]?.marks.push(index + 1);
  });
  return all;
}

function sentenceAt(all: readonly Sentence[], at: number): number | undefined {
  const next = all.findIndex(({ to }) => at < to);
  if (next < 0) return all.length > 0 && at - (all.at(-1)?.to ?? 0) <= BEFORE_MS ? all.length - 1 : undefined;
  if ((all[next]?.from ?? 0) - at <= BEFORE_MS) return next;
  const before = all[next - 1];
  return before && at - before.to <= BEFORE_MS ? next - 1 : undefined;
}

const splitter = new Intl.Segmenter("en", { granularity: "sentence" });

/** Nobody says when each word was spoken, so the time between two pauses is shared out by how long the sentences in it are. */
function sentencesIn({ id, text, from, to, times: said = [[text.length, from, to]] }: Heard): Sentence[] {
  const parts = [...splitter.segment(text)].map(({ segment, index }) => ({ text: segment.trim(), start: index, end: index + segment.length }));
  const pieces = said.map(([end, start, stop], index) => ({ start: said[index - 1]?.[0] ?? 0, end, from: start, to: stop }));
  const when = (letter: number, piece = pieces.at(-1)) => (piece ? piece.from + ((piece.to - piece.from) * (letter - piece.start)) / Math.max(1, piece.end - piece.start) : from);
  return parts.flatMap((part) =>
    part.text ? [{ text: part.text, from: when(part.start, pieces.find(({ end }) => end > part.start)), to: when(part.end, pieces.find(({ end }) => end >= part.end)), marks: [], of: id }] : []);
}

/** What is known of his wish so far. */
export type Standing = {
  /** Phrases nobody has answered yet. */
  waiting: Heard[];
  /** The picture has to change. */
  isPicture: boolean;
  /** He wants something, and nobody can tell what: the last answer says so, or he drew and said nothing. */
  isUnclear: boolean;
};

export function standingOf({ heard: phrases, marks, pictures = [], answers = [] }: CardNote): Standing {
  const known = new Set(answers.flatMap(({ ids }) => ids));
  // Praise after it makes nothing clearer.
  const last = answers.findLast(({ kinds: all, isUnclear }) => isUnclear || all.length > 0);
  return {
    waiting: phrases.filter(({ id }) => !known.has(id)),
    // A picture says what he wants, also without a word.
    isPicture: pictures.length > 0 || answers.some(({ kinds: all }) => all.includes("picture")),
    isUnclear: pictures.length === 0 && (last?.isUnclear ?? (marks.length > 0 && phrases.length === 0)),
  };
}

/** An answer, in the order he said things. A later one about the same words takes its place. */
export function withAnswer(note: CardNote, one: Answer): CardNote {
  const others = (note.answers ?? []).filter(({ ids }) => !ids.some((id) => one.ids.includes(id)));
  const at = (each: Answer) => note.heard.findIndex(({ id }) => id === each.ids[0]);
  return { ...note, answers: [...others, one].sort((a, b) => at(a) - at(b)) };
}

/** For `what`, when the picture shows who somebody is. */
export const THEM = "them";

export function wishOf(note: CardNote): Wish {
  const { answers = [], marks, was: before } = note;
  const seen = answers.flatMap((each) => each.seen ?? []);
  const sentences = sentencesOf(note).map(({ text, marks: numbers, of }) => {
    const kinds = answers.find(({ ids }) => ids.includes(of))?.kinds ?? [];
    return { text, marks: numbers, ...(kinds.length > 0 && !kinds.includes("picture") && { isHeard: true }) };
  });
  const pictures = (note.pictures ?? []).flatMap(({ id, assetId }) => {
    if (!assetId) return [];
    const said = answers.flatMap((each) => each.like ?? []);
    // One he put here since, instead of another or beside it, is for the same as he said last.
    const what = (said.findLast((each) => each.id === id) ?? said.at(-1))?.what;
    return [{ assetId, ...(what && what !== THEM && { what }) }];
  });
  return { sentences, marks, ...(pictures.length > 0 && { pictures }), ...(seen.length > 0 && { seen }), ...(before && { was: before }) };
}

/** His wish as a list. The numbers are those on his marks, and a sentence without a mark has none. */
export function listOf({ sentences, marks, pictures = [], seen = [] }: Wish): string {
  const mute = marks.flatMap((_, index) => (sentences.some((each) => each.marks.includes(index + 1)) ? [] : [index + 1]));
  const lines = sentences.filter(({ isHeard }) => !isHeard).map(({ text, marks: numbers }) => (numbers.length > 0 ? `${numbers.length > 1 ? "Marks" : "Mark"} ${numbers.join(" and ")}: ${text}` : `Without a mark: ${text}`));
  return [...lines, ...(seen.length > 0 ? [`In short: ${seen.join(" ")}`] : []), ...(pictures.length > 0 ? [`They put ${pictures.length > 1 ? `${pictures.length} pictures` : "a picture"} with it.`] : []), ...(mute.length > 0 ? [`They said nothing about ${mute.length > 1 ? "marks" : "mark"} ${mute.join(" and ")}.`] : [])].join("\n");
}
