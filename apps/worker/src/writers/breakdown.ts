import * as z from "zod/mini";
import type { EntityOf } from "../../../web/src/protocol/index.ts";
import { isSeveralLines, parseScript, speakersIn } from "../../../web/src/story/parse.ts";
import { page, part } from "../agents/prompts.ts";
import type { Snapshot } from "../snapshot.ts";
import { describeBrand, describePerson, describePlace, lookOf } from "./brief.ts";
import { firstShot, type Kept, pictures, type WrittenScene } from "./script.ts";
import { describeUnseen } from "./shots.ts";

/** One thing he wrote. `said` is for words that somebody says, which nobody may touch. */
export type Row = { mark: string; kind: "said" | "told"; speaker: string; text: string; kept?: Kept };

const QUOTE = /[“"]([^“”"]+)[”"]/g;
/** Fewer words in quotes are a title, or a word he doubts. */
const SHORTEST_SPEECH = 6;

/** His script as numbered rows, so a model can say where each one goes without writing it again. */
export function rowsOf(now: Snapshot, from: "idea" | "script"): Row[] {
  const rows: Omit<Row, "mark">[] = [];
  const told = (text: string) => {
    let at = 0;
    // Between two quotes there can be a comma. A row of its own is never nothing, whatever is in it.
    const between = (part: string) => /[\p{L}\p{N}]/u.test(part) && push("told", part);
    for (const quote of text.matchAll(QUOTE)) {
      const words = quote[1] ?? "";
      if (words.trim().split(/\s+/).length < SHORTEST_SPEECH) continue;
      between(text.slice(at, quote.index));
      push("said", words);
      at = quote.index + quote[0].length;
    }
    if (at === 0) push("told", text);
    else between(text.slice(at));
  };
  const push = (kind: Row["kind"], text: string, speaker = "") => {
    if (text.trim()) rows.push({ kind, speaker, text: text.trim() });
  };
  // Lines typed one at a time are read one at a time, and "percy: yes" is only a speech to who knows Percy.
  const beatsNow = now.list("beat").map(({ data }) => data);
  const speakers = [...speakersIn(beatsNow.flatMap(({ line }) => line.split("\n"))), ...beatsNow.flatMap(({ speaker }) => speaker ?? [])];
  const read = (text: string) => {
    for (const { title, action, sound, beats } of parseScript(text, speakers)) {
      if (title) push("told", `Scene: ${title}`);
      told(action);
      if (sound) push("told", `Sound: ${sound}`);
      for (const beat of beats) {
        told(beat.action);
        if (beat.speaker) push("said", beat.line, beat.speaker);
        else told(beat.line);
      }
    }
  };
  if (from === "idea") read(now.project.data.idea ?? "");
  else {
    for (const { id, data } of now.scenes.filter((scene) => scene.data.status !== "approved")) {
      if (data.title) push("told", `Scene: ${data.title}`);
      told(data.action);
      if (data.sound) push("told", `Sound: ${data.sound}`);
      for (const { data: beat } of now.beatsOf(id)) {
        const before = rows.length;
        told(beat.action);
        // Someone who typed a whole script into one line still has all of it here.
        const isOneLine = !isSeveralLines(beat.line);
        if (beat.speaker && isOneLine) push("said", beat.line, beat.speaker);
        else read(beat.speaker ? `${beat.speaker}: ${beat.line}` : beat.line);
        const { sceneId: _s, order: _o, speaker: _w, line: _l, action: _a, ...kept } = beat;
        const last = rows.at(-1);
        if (isOneLine && last && rows.length > before) last.kept = kept;
      }
    }
  }
  return rows.map((row, index) => ({ ...row, mark: `R${index + 1}` }));
}

/** `said` is what somebody says, and `told` everything else. */
export const describeRow = ({ mark, kind, speaker, text }: Row): string => `${mark} [${kind}] ${speaker ? `${speaker}: ` : ""}${text}`;

export const breakdown = z.object({
  title: z.string(),
  ...pictures,
  scenes: z
    .array(
      z.object({
        title: z.string(),
        action: z.string(),
        sound: z.string(),
        rows: z.array(z.string()),
        ...firstShot,
        beats: z
          .array(z.object({ row: z.string(), use: z.enum(["say", "do", "none"]), speaker: z.string(), line: z.string(), action: z.string(), pause: z.number(), seconds: z.number() }))
          .check(z.minLength(1)),
      }),
    )
    .check(z.minLength(1)),
});
export type Breakdown = z.infer<typeof breakdown>;

/** Every row has a place, and every speech exactly one. */
export function checkRows({ scenes }: Breakdown, rows: readonly Row[]): string | undefined {
  const inBeats = scenes.flatMap(({ beats }) => beats.filter(({ use }) => use !== "none").map(({ row }) => row));
  const placed = new Set([...inBeats, ...scenes.flatMap((scene) => scene.rows)]);
  const list = (marks: readonly string[], what: string) => marks.length > 0 && `${marks.join(", ")} ${what}`;
  const known = new Set(rows.map(({ mark }) => mark));
  const order = inBeats.map((mark) => rows.findIndex((row) => row.mark === mark));
  const wrong = [
    list(rows.filter(({ kind, mark }) => (kind === "said" ? !inBeats.includes(mark) : !placed.has(mark))).map(({ mark }) => mark), "missing"),
    list([...new Set(inBeats.filter((mark, index) => inBeats.indexOf(mark) !== index))], "used twice"),
    list([...placed].filter((mark) => !known.has(mark)), "not a row"),
    order.some((at, index) => index > 0 && at < (order[index - 1] ?? 0)) && "the rows in the beats are not in their order",
  ];
  return wrong.filter(Boolean).join("; ") || undefined;
}

/** A line that became part of a scene's picture leaves its click to the line before it, or a talk would run on. */
function clicksFor(rows: readonly Row[], placed: ReadonlySet<string>): Map<string, Kept["advance"]> {
  const clicks = new Map<string, Kept["advance"]>();
  let last: Row | undefined;
  for (const row of rows) {
    if (placed.has(row.mark)) last = row;
    else if (last && row.kept?.advance?.type === "cue" && (clicks.get(last.mark) ?? last.kept?.advance)?.type === "auto") clicks.set(last.mark, row.kept.advance);
  }
  return clicks;
}

const lettersIn = (text: string): string => text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");

/** The scenes with his own words put in. What the model wrote beside a speech of his is not used. */
export function scenesFrom({ scenes }: Breakdown, rows: readonly Row[]): WrittenScene[] {
  const his = new Map(rows.map((row) => [row.mark, row]));
  const clicks = clicksFor(rows, new Set(scenes.flatMap(({ beats }) => beats.filter(({ use }) => use !== "none").map(({ row }) => row))));
  return scenes.map(({ rows: _, beats, ...scene }) => ({
    ...scene,
    beats: beats.map(({ row: mark, use, ...beat }) => {
      const row = use === "none" ? undefined : his.get(mark);
      if (!row) return beat;
      const speaker = row.speaker || beat.speaker;
      const click = clicks.get(mark);
      const kept = { ...row.kept, ...(click && { advance: click }) };
      // Only tidied up, it is still what he wrote.
      if (use === "say" || (lettersIn(beat.line) && lettersIn(beat.line) === lettersIn(row.text))) return { ...beat, speaker, line: row.text, kept };
      // A recording says other words than the line that is written here, and somebody else may say it.
      const { voiceAssetId: _, characterId: _who, ...rest } = kept;
      return { ...beat, kept: rest, speaker: beat.line.trim() ? beat.speaker || row.speaker : "", action: row.speaker ? `${row.speaker}: ${row.text}` : row.text };
    }),
  }));
}

export function breakdownPrompt(now: Snapshot, rows: readonly Row[], from: "idea" | "script"): string {
  const { type, aspect, idea = "" } = now.project.data;
  return page(
    part("The job", `${type === "presentation" ? "A talk with moments on screen" : "A filmed commercial"}, ${aspect}. It is as long as their script is.`),
    part("The brand", describeBrand(now)),
    part("What everything in the film looks like", lookOf(now)),
    part("The cast", castOf(now, rows).map(describePerson)),
    part("The places the film has", now.places.map(describePlace)),
    part("Who may not be seen or named", describeUnseen(now)),
    // Once it is in scenes, the row that said "she" may be gone.
    part("What they first wrote", from === "script" && idea.trim() ? ["Only to learn who the people are. The script below is what counts, and nothing from here goes into it.", "", idea] : ""),
    part("Their script, row by row", rows.map(describeRow)),
  );
}

/** Whoever speaks in it counts too, also when the idea didn't name them. */
export function castOf(now: Snapshot, rows: readonly Row[]): EntityOf<"character">[] {
  const speakers = new Set(rows.map(({ speaker }) => speaker.toLowerCase()));
  const already = new Set(now.cast.map(({ id }) => id));
  return now.list("character").filter(({ id, data }) => already.has(id) || (data.likeness !== "blocked" && speakers.has(data.name.toLowerCase())));
}
