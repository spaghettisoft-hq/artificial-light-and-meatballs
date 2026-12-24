export type ParsedBeat = { speaker?: string; line: string; action: string };
export type ParsedScene = {
  /** Null for words that came before the first heading. */
  title: string | null;
  action: string;
  sound: string;
  beats: ParsedBeat[];
};

const FOUNTAIN_HEADING = /^(?:INT|EXT|EST|I\/E)\b[./ ]/i;
const FORCED_HEADING = /^\.(?=[^.\s])/;
const HASH_HEADING = /^#{1,6}\s+(?=\S)/;
const SCENE_HEADING = /^scene\s+\d+[a-z]?\b[\s:.\-–—]*/i;
const NUMBER_HEADING = /^\d{1,3}[.)]\s+(?=\S)/;
const SOUND = /^(sound|sfx|fx|audio|sound cue|music)\s*:\s*(?=\S)/i;
const ACTION = /^(?:action|visual)\s*:\s*(?=\S)/i;
const TRANSITION = /^(?:>.*|[A-Z][A-Z ]* TO:|FADE (?:IN|OUT)[.:]?)$/;
const PARENTHETICAL = /^\((.*)\)$/;
const TITLE_PAGE = /^(?:title|credit|author|authors|source|draft date|contact|copyright|notes)\s*:/i;
const EXTENSION = /\s*\(([^)]*)\)\s*$/;

/** "GAIL: hello", or "On screen: WE REGRET ASKING." A sentence with a colon in it is not a speaker. */
const SPOKEN = /^(\p{Lu}[\p{L}\p{N} .'’&-]{0,38}?(?:\s*\([^)]*\))?)\s*:(?:\s+(.*)|$)/u;

/** The same with a small letter, for "percy: yes" in a script that has a Percy. */
const SPOKEN_SMALL = /^(\p{Ll}[\p{L}\p{N} .'’&-]{0,38}?)\s*:(?:\s+(.*)|$)/u;

/** More than one line with something on it. A line of a script is never several. */
export const isSeveralLines = (text: string): boolean => /\S[^\S\n]*\n\s*\S/.test(text);

const isCaps = (text: string) => /\p{Lu}/u.test(text) && !/\p{Ll}/u.test(text);

/** Three words at most, so "Remember what she said: nothing" stays a sentence. */
const isName = (text: string) => text.replace(EXTENSION, "").trim().split(/\s+/).length <= 3;

function isCue(line: string, next: string | undefined, afterGap: boolean): boolean {
  if (line.startsWith("@")) return true;
  const name = line.replace(EXTENSION, "").replace(/\s*\^$/, "");
  return afterGap && Boolean(next?.trim()) && name.length <= 38 && isCaps(name) && !/[.!?:,…]$/.test(name) && isName(name);
}

/** Heading text, or null when the line is not a heading. */
function headingOf(line: string, afterGap: boolean): string | null {
  if (FOUNTAIN_HEADING.test(line)) return line.replace(/\s*#[^#]+#\s*$/, "");
  for (const mark of [FORCED_HEADING, HASH_HEADING, SCENE_HEADING]) {
    if (mark.test(line)) return line.replace(mark, "").trim();
  }
  const isShort = line.length < 60 && !/[.!?,:]$/.test(line);
  return afterGap && isShort && NUMBER_HEADING.test(line) ? line.replace(NUMBER_HEADING, "") : null;
}

/**
 * Reads a script as people paste it: Fountain, "Name: line", numbered scenes, or plain lines. Every
 * word lands somewhere. When it is unsure what a line is, it keeps it as action or as a line. `speakers`
 * are the ones it can't see in this text, when it is a piece of a script.
 */
export function parseScript(text: string, speakers: readonly string[] = []): ParsedScene[] {
  const lines = text.replace(/\r\n?|\u2028|\u2029/g, "\n").replace(/[\u00a0\ufeff]/g, " ").split("\n").map((line) => line.trim());
  const isScreenplay = lines.some((line, index) => FOUNTAIN_HEADING.test(line) || isCue(line, lines[index + 1], !lines[index - 1]));
  const reader = new Reader(isScreenplay, new Map([...speakers, ...speakersIn(lines).reverse()].map((name) => [name.toLowerCase(), name])));
  lines.forEach((line, index) => reader.read(line, lines[index + 1], index === 0 || !lines[index - 1]));
  return reader.finish();
}

/** Everybody who speaks after a "Name:", in order. */
export const speakersIn = (lines: readonly string[]): string[] => lines.flatMap((line) => SPOKEN.exec(line.trim())?.[1]?.replace(EXTENSION, "").trim() ?? []).filter(isName);

class Reader {
  private readonly scenes: ParsedScene[] = [];
  private scene: ParsedScene = { title: null, action: "", sound: "", beats: [] };
  /** The speech being read. A blank line ends it. */
  private speech: ParsedBeat | null = null;
  /** Action seen since the last line, waiting for the one it leads into. */
  private lead = "";
  private started = false;

  private readonly isScreenplay: boolean;
  private readonly names: ReadonlyMap<string, string>;

  constructor(isScreenplay: boolean, names: ReadonlyMap<string, string>) {
    this.isScreenplay = isScreenplay;
    this.names = names;
  }

  read(line: string, next: string | undefined, afterGap: boolean): void {
    if (line === "") {
      this.speech = null;
      return;
    }
    const heading = headingOf(line, afterGap);
    if (heading !== null) {
      this.endScene();
      this.scene = { title: heading, action: "", sound: "", beats: [] };
      this.started = true;
      return;
    }
    const isTitlePage = !this.started && TITLE_PAGE.test(line);
    if (isTitlePage || TRANSITION.test(line) || ACTION.test(line)) {
      this.addAction(line.replace(ACTION, ""));
      return;
    }
    this.started = true;
    const sound = SOUND.exec(line);
    if (sound) {
      const isMusic = sound[1]?.toLowerCase() === "music";
      this.scene.sound = joined(this.scene.sound, isMusic ? line : line.replace(SOUND, ""), " · ");
      return;
    }
    const aside = PARENTHETICAL.exec(line);
    if (aside && this.speech && !this.speech.line) {
      this.speech.action = joined(this.speech.action, aside[1] ?? "", "\n");
      return;
    }
    const spoken = SPOKEN.exec(line);
    if (spoken?.[1] && isName(spoken[1])) {
      this.speak(spoken[1], spoken[2] ?? "");
      return;
    }
    const small = SPOKEN_SMALL.exec(line);
    const known = small?.[1] && this.names.get(small[1]);
    if (known) {
      this.speak(known, small[2] ?? "");
      return;
    }
    if (isCue(line, next, afterGap)) {
      this.speak(line.replace(/^@/, "").replace(/\s*\^$/, ""), "");
      return;
    }
    if (this.speech) this.speech.line = joined(this.speech.line, line, " ");
    else if (this.isScreenplay) this.addAction(line.replace(/^!/, ""));
    else this.addBeat({ line, action: "" });
  }

  finish(): ParsedScene[] {
    this.endScene();
    return this.scenes;
  }

  private speak(name: string, line: string): void {
    const extension = EXTENSION.exec(name)?.[1] ?? "";
    this.speech = this.addBeat({ speaker: name.replace(EXTENSION, "").trim(), line, action: extension });
  }

  private addBeat(beat: ParsedBeat): ParsedBeat {
    const made = { ...beat, action: joined(this.lead, beat.action, "\n") };
    this.lead = "";
    this.scene.beats.push(made);
    return made;
  }

  private addAction(text: string): void {
    this.speech = null;
    if (this.scene.beats.length === 0 && !this.lead) this.scene.action = joined(this.scene.action, text, "\n");
    else this.lead = joined(this.lead, text, "\n");
  }

  private endScene(): void {
    if (this.lead) this.addBeat({ line: "", action: "" });
    this.speech = null;
    const { title, action, sound, beats } = this.scene;
    if (title !== null || action || sound || beats.length > 0) this.scenes.push(this.scene);
  }
}

const joined = (a: string, b: string, by: string) => (a && b ? a + by + b : a || b);
