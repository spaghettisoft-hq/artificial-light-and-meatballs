import * as z from "zod/mini";
import type { EntityOf } from "../../../web/src/protocol/index.ts";
import { page, part } from "../agents/prompts.ts";
import type { Snapshot } from "../snapshot.ts";
import { type Row, rowsOf } from "./breakdown.ts";
import { briefFor, WORDS_PER_SECOND, wordsIn } from "./brief.ts";
import { isHis } from "./lines.ts";
import { firstShot, pictures, type WrittenScene } from "./script.ts";
import { beatsIn, describeUnseen, unknownIn } from "./shots.ts";
import { together, type WayPicture, withWays } from "./ways.ts";

type Script = EntityOf<"pitch">;

/** A finished script in scenes. It has only marks for the lines, so there is no way to change a word that is said. `action` is for one of a writer's that doesn't fit the camera. */
export const cut = z.object({
  ...pictures,
  scenes: z.array(z.object({
    title: z.string(), action: z.string(), sound: z.string(), ...firstShot,
    lines: z.array(z.object({ line: z.string(), action: z.string(), pause: z.number(), seconds: z.number() })).check(z.minLength(1)),
  })).check(z.minLength(1)),
});
export type Cut = z.infer<typeof cut>;

const markOf = (index: number): string => `L${index + 1}`;

/** How long something that nobody says takes, and how long a scene is, at least and at most. */
const SILENT_SECONDS = 1.5;
const [SHORT_SCENE, LONG_SCENE] = [7.5, 10];

/** How long it runs and how many scenes that makes. A model can't tell from the words. */
function sizeOf({ data: { lines } }: Script): string {
  const seconds = wordsIn(lines.map(({ text }) => text).join(" ")) / WORDS_PER_SECOND + lines.filter(({ text }) => !text).length * SILENT_SECONDS;
  const [few, many] = [Math.max(1, Math.round(seconds / LONG_SCENE)), Math.max(1, Math.round(seconds / SHORT_SCENE))];
  return `It runs about ${Math.round(seconds)} seconds, so it has about ${few === many ? few : `${few} to ${many}`} scenes.`;
}

/**
 * Every line is in it once and in its place. A part that could go another way has its scenes to itself, and what
 * another way replaces at once is in one of them.
 */
export function checkCut(now: Snapshot, { scenes }: Cut, script: Script): string | undefined {
  const { lines, parts = [] } = script.data;
  const canSwap = new Set(parts.filter(({ others = [] }) => others.length > 0).map(({ id }) => id));
  const markFor = new Map(lines.map((line, index) => [line.id, markOf(index)]));
  const partOf = new Map(lines.map((line, index) => [markOf(index), line.part]));
  const used = scenes.flatMap((scene) => scene.lines.map(({ line }) => line.trim()));
  const wanted = [...partOf.keys()];
  const missing = wanted.filter((mark) => !used.includes(mark));
  const twice = [...new Set(used.filter((mark, index) => used.indexOf(mark) !== index))];
  const unknown = used.filter((mark) => !partOf.has(mark));
  const mixed = scenes.filter((scene) => {
    const here = new Set(scene.lines.map(({ line }) => partOf.get(line.trim())));
    return here.size > 1 && [...here].some((id) => id && canSwap.has(id));
  }).map(({ title }) => `“${title}”`);
  const sceneOf = new Map(scenes.flatMap((scene, index) => scene.lines.map(({ line }) => [line.trim(), index] as const)));
  const torn = together(now, script).map((group) => group.map(({ id }) => markFor.get(id) ?? "")).filter((group) => new Set(group.map((mark) => sceneOf.get(mark))).size > 1);
  const wrong = [
    missing.length > 0 && `${missing.join(", ")} missing`, twice.length > 0 && `${twice.join(", ")} used twice`, unknown.length > 0 && `there is no ${unknown.join(", ")}`,
    missing.length + twice.length + unknown.length === 0 && used.join() !== wanted.join() && "the lines are not in their order",
    mixed.length > 0 && `${mixed.join(", ")} ${mixed.length === 1 ? "has" : "have"} lines of another part than the one that has other ways`,
    missing.length === 0 && torn.length > 0 && torn.map((group) => `${group.join(", ")} belong in one scene`).join("; "),
  ];
  return wrong.filter(Boolean).join("; ") || undefined;
}

const begun = z.object({ scenes: z.array(z.unknown()) });
const decided = z.object({ title: z.string(), camera: z.string(), lines: z.array(z.object({ line: z.string() })) });

/** What is decided of a cut that may still be being written. Its last scene is left out until all of it is there, because half a mark is another line's. */
export function scenesSoFar(raw: unknown, { data: { lines } }: Script, isWhole = false): Decided {
  const ids = new Map(lines.map(({ id }, index) => [markOf(index), id]));
  const scenes = begun.safeParse(raw).data?.scenes ?? [];
  return (isWhole ? scenes : scenes.slice(0, -1)).flatMap((one) => {
    const { data } = decided.safeParse(one);
    return data ? [{ title: data.title.trim(), camera: data.camera.trim(), lines: data.lines.flatMap(({ line }) => ids.get(line.trim()) ?? []) }] : [];
  });
}

type Decided = NonNullable<Script["data"]["scenes"]>;

/**
 * Reads the scenes of a cut while it is written. When it has to start over, what it had stands until a new scene has
 * those lines. `goOver` is for an answer that is whole, and that the check sent back.
 */
export class CutReader {
  private readonly script: Script;
  private before: Decided = [];
  private now: Decided = [];
  private shown: string;

  constructor(script: Script) {
    this.script = script;
    this.shown = JSON.stringify(script.data.scenes ?? []);
  }

  read(raw: unknown): { scenes: Decided } | undefined {
    const next = scenesSoFar(raw, this.script);
    if (next.length < this.now.length) this.before = this.all();
    this.now = next;
    const scenes = this.all();
    const text = JSON.stringify(scenes);
    if (text === this.shown) return undefined;
    this.shown = text;
    return { scenes };
  }

  goOver(answer: Cut): void {
    this.before = scenesSoFar(answer, this.script, true);
    this.now = [];
  }

  private all(): Decided {
    const has = new Set(this.now.flatMap(({ lines }) => lines));
    return [...this.now, ...this.before.map((one) => ({ ...one, lines: one.lines.filter((id) => !has.has(id)), again: true })).filter(({ lines }) => lines.length > 0)];
  }
}

/** The scenes with the script's own words in them, and each line knows which one of the script it is. */
export function scenesOfCut(now: Snapshot, { scenes }: Cut, script: Script, idFor: (step: string) => string, pictures: readonly WayPicture[] = []): WrittenScene[] {
  const { id, data: { lines } } = script;
  const known = new Map(lines.map((line, index) => [markOf(index), line]));
  const written = scenes.map(({ lines: marks, ...scene }): WrittenScene => ({
    ...scene,
    beats: marks.flatMap(({ line: mark, action, pause, seconds }) => {
      const line = known.get(mark.trim());
      return line ? [{ speaker: line.speaker ?? "", line: line.text, action: (!isHis(now, line.action ?? "") && action.trim()) || (line.action ?? ""), pause, seconds, kept: { from: { pitchId: id, lineId: line.id } } }] : [];
    }),
  }));
  return withWays(now, script, written, pictures, idFor);
}

/** While somebody else describes the people. */
export const LOOKS_ELSEWHERE = part("Looks", "Everybody in the script gets a look from somebody else, also the new ones, so leave them out of `looks`. It is only for somebody the script doesn't have and you put into a scene, and mostly empty: age, build, hair and face in `look`, one outfit in `clothes`.");

/** With `isCast` everybody in the script is being described beside this, so it names only whom the script doesn't have. */
export function cutPrompt(now: Snapshot, script: Script, isCast = false): string {
  const { title, premise, lines, parts = [] } = script.data;
  const marks = new Map(lines.map((line, index) => [line.id, markOf(index)]));
  const groups = together(now, script);
  const spoken = ({ speaker, text, action }: (typeof lines)[number]): string => `${speaker ? `${speaker}: ` : ""}${text}${action ? ` (${action})` : ""}`;
  const told = new Map(rowsOf(now, "idea").filter(({ kind }) => kind === "told").map((row) => [row.mark, row]));
  const describe = ({ id, name, what, rows, others = [] }: (typeof parts)[number]): string => {
    const asks = rows.flatMap((mark) => told.get(mark) ?? []).map(({ text }: Row) => `The director wrote here: ${text}`);
    const said = lines.flatMap((line, index) => (line.part === id ? `${markOf(index)}. ${spoken(line)}` : []));
    const one = groups.filter(([first]) => first?.part === id).map((group) => `In one scene: ${group.map((line) => marks.get(line.id)).join(", ")}`);
    return [`## ${name}`, "", what, ...(others.length > 0 ? ["Has other ways."] : []), ...asks, "", ...said, ...one, ""].join("\n");
  };
  return page(briefFor(now), isCast ? LOOKS_ELSEWHERE : part("Who has no look yet, so `looks` has them", unknownIn(now, beatsIn(lines)).map((name) => `- ${name}`)), part("Who may not be seen or named", describeUnseen(now)), part("The script, part by part", [`“${title}”`, premise, sizeOf(script), "", ...parts.map(describe)]));
}
