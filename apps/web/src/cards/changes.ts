import type { Beat, Scene } from "../story/read";
import type { Kind } from "./note";

/*
 * What he says about a scene, and what comes of it. The page asks with the scene as it is on his screen, and
 * the crew answers with nothing but the changes, so the script follows him while he talks. `agents/card.md`
 * describes the answer.
 */

export type Changes = {
  /** Empty when he asked for nothing, such as when he likes it. */
  kinds: Kind[];
  /** He wants something, and nobody could tell what. */
  isUnclear: boolean;
  /** By the number of the line, from 1. */
  lines: { number: number; text: string }[];
  acts: { number: number; text: string }[];
  cuts: number[];
  adds: { after: number; speaker: string; text: string; action: string }[];
  /** Words in what we see that something else is true for now. */
  sees: { old: string; text: string }[];
  picture?: string;
  camera?: string;
  voices: { name: string; voice: string; speed: number }[];
  /** How fast a line is said, against how its speaker talks. */
  paces: { number: number; pace: number }[];
};

const FORM = /^(?:(line|act|pace) (\d+)|cut (\d+)|add (\d+) ([^:]+)|(see|picture|camera)|voice ([^:]+)) *(?::(.*))?$/i;

/** Reads an answer. A line it can't read is left out, and one about a line that isn't there does nothing. */
export function changesIn(answer: string, beats: readonly Beat[]): Changes {
  const [first = "", ...rest] = answer.split("\n").map((line) => line.trim()).filter(Boolean);
  const said = new Set(first.toLowerCase().split(/[^a-z]+/));
  const changes: Changes = { kinds: [], isUnclear: said.has("unclear"), lines: [], acts: [], cuts: [], adds: [], sees: [], voices: [], paces: [] };
  if (changes.isUnclear || said.has("none")) return changes;
  const isLine = (number: number) => number >= 1 && number <= beats.length;
  for (const line of rest) {
    const found = FORM.exec(line);
    if (!found) continue;
    const [, what = "", numbered, cut, after, speaker = "", seen = "", name, tail = ""] = found;
    const text = unlessSilent(tail.trim());
    const number = Number(numbered ?? cut ?? after);
    const kind = what.toLowerCase();
    if (kind === "line" && isLine(number)) {
      const beat = beats[number - 1];
      const [line, action] = beat?.data.line.trim().endsWith(")") ? [text, ""] : withoutBrackets(text);
      put(changes.lines, { number, text: withoutName(line, beat) });
      if (action && action !== beat?.data.action.trim() && !changes.acts.some((act) => act.number === number)) changes.acts.push({ number, text: action });
    } else if (kind === "act" && isLine(number)) put(changes.acts, { number, text });
    else if (kind === "pace" && isLine(number) && Number(text) > 0) put(changes.paces, { number, pace: within(Number(text)) });
    else if (cut && isLine(number)) changes.cuts = [...new Set([...changes.cuts, number])];
    else if (after && number <= beats.length && text) {
      const [line, action] = withoutBrackets(text);
      // One that somebody has already is only copied from the scene above.
      if (line) changes.adds.push({ after: number, speaker: speaker.trim(), text: line, action: beats.some(({ data }) => data.action.trim() === action) ? "" : action });
    } else if (seen.toLowerCase() === "see") {
      const [old = "", next] = text.split(/\s+(?:>|->|→)\s+|^>\s*/).map((part) => part.trim());
      if (next) changes.sees.push({ old, text: next });
    } else if (seen && text) changes[seen.toLowerCase() as "picture" | "camera"] = text;
    else if (name) {
      const [voice = "", speed] = text.split(",").map((part) => part.trim());
      const whose = name.trim();
      changes.voices = [...changes.voices.filter((each) => each.name !== whose), { name: whose, voice, speed: within(Number(speed) || 1) }];
    }
  }
  // What it wrote counts, and not what it said it would. What somebody does is seen as well as read.
  if (changes.lines.length + changes.acts.length + changes.cuts.length + changes.adds.length + changes.sees.length > 0) changes.kinds.push("words");
  if (changes.picture || changes.camera || changes.sees.length > 0 || changes.acts.length > 0) changes.kinds.push("picture");
  if (changes.voices.length + changes.paces.length > 0) changes.kinds.push("voice");
  // It named a change and then wrote none that can be read. That is no reason to call the scene good.
  if (changes.kinds.length === 0) changes.isUnclear = true;
  return changes;
}

const within = (speed: number): number => Math.min(1.5, Math.max(0.6, speed));

/** It may say something twice, when it thinks better of it. The last one counts. */
function put<T extends { number: number }>(all: T[], one: T): void {
  const at = all.findIndex(({ number }) => number === one.number);
  all.splice(at < 0 ? all.length : at, at < 0 ? 0 : 1, one);
}

const unlessSilent = (text: string): string => text.replace(/^\((?:silent|none|nothing)\)$|^none$/i, "");

/** The scene it was given has what somebody does in brackets after a line, and it copies that. Nobody says it. */
function withoutBrackets(text: string): [line: string, action: string] {
  const found = /^(.*?)\s*\(([^()]*)\)$/.exec(text);
  return found ? [unlessSilent(found[1] ?? ""), found[2]?.trim() ?? ""] : [text, ""];
}

/** It sometimes says who speaks, as the scene it was given does. */
function withoutName(text: string, beat: Beat | undefined): string {
  const name = beat?.data.speaker?.trim();
  return name && text.toLowerCase().startsWith(`${name.toLowerCase()}:`) ? text.slice(name.length + 1).trim() : text;
}

type Asking = {
  scene: Scene;
  number: number;
  /** What the film is for, so that "our app" means something. */
  product?: { name: string; text: string } | undefined;
  /** How far it may go, line by line. */
  limits?: readonly string[];
  beats: readonly Beat[];
  camera: string;
  /** The rough voice each of them has, by the name in the script. */
  voices: ReadonlyMap<string, string>;
  said: string;
  /** The marks he drew while he said it, by their numbers, and where they lie. */
  marks: readonly { number: number; what: string }[];
  /** What he said just before, when its changes aren't in the scene yet. */
  before?: readonly string[];
  /** How many pictures he has put with what he says. */
  pictures?: number;
};

/** The crew doesn't see them, and has to know what "like this" is about. */
export const withPictures = (count: number): string[] => (count > 0 ? [`They have put ${count === 1 ? "a picture of their own" : `${count} pictures of their own`} with it, for whoever draws.`] : []);

/** He asked for pictures from the web. */
export const asksForWeb = (answer: string): boolean => /\bfetch\b/i.test(answer.trim().split("\n")[0] ?? "");
export const NO_WEB = "ALM can’t get pictures from the web here. Paste one on this card, or drop it here, and it goes along.";

/** What the crew is asked, about one sentence. */
export function askAbout({ scene, number, product, limits = [], beats, camera, voices, said, marks, before = [], pictures = 0 }: Asking): string {
  const lines = beats.map(({ data: { speaker, line, action, pace = 1 } }, index) => {
    const name = speaker?.trim();
    const voice = name && voices.get(name);
    return `${index + 1}. ${name ? `${name}${voice ? ` [voice: ${voice}]` : ""}${pace === 1 ? "" : ` [pace: ${pace}]`}: ` : ""}${line.trim() || "(silent)"}${action.trim() ? ` (${action.trim()})` : ""}`;
  });
  const [seen, seenHow] = [scene.data.action.trim(), camera.trim()];
  const film = product && `The film is for ${product.name}${product.text.trim() ? `: ${product.text.trim()}` : ""}.`.replace(/\.\.$/, ".");
  const scenery = [film, ...limits, `Scene ${number}, “${scene.data.title}”.`, seen && `What we see: ${seen}`, seenHow && `Camera: ${seenHow}`, ...lines].filter(Boolean);
  const drawn = marks.map((mark) => `While they said it they drew mark ${mark.number}: ${mark.what}.`);
  const late = before.map((each) => `What you answered to “${each.trim()}” isn't in it yet, and counts.`);
  return `${[...scenery, ...late].join("\n")}\n\n${[`The director says: “${said.trim()}”`, ...drawn, ...withPictures(pictures)].join("\n")}`;
}
