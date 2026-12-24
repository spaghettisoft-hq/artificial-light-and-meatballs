import { loudness, RATE } from "./sound";

/** A stretch of a memo with words in it, in samples. */
export type Phrase = { from: number; to: number };

const WINDOW = RATE / 50;
/** Loudness is taken over this many windows, because a single one jumps about even in a steady room. */
const SMOOTH = 5;
const seconds = (count: number): number => Math.round((count * RATE) / WINDOW);
/** How long he is silent before a phrase ends, and how long one can be, in seconds. */
export type Cut = { pause: number; longest: number };
/** Short, so that he sees words soon. They are only a draft, because he pauses in the middle of a thought too, and even of a word. */
export const DRAFT: Cut = { pause: 0.6, longest: 9 };
/** While the microphone stays on, this is the end of a thought. The studio takes a minute at once. */
export const THOUGHT: Cut = { pause: 1.5, longest: 50 };
/** While he holds the key he isn't done. He draws, or looks for a word. */
export const HELD: Cut = { ...THOUGHT, pause: 4 };
/** A click or a cough is shorter than any word. */
const SHORTEST = seconds(0.12);
/** Where to look for the quietest place to cut him off, counted back from the end. */
const LOOK_BACK = seconds(4);
/** What goes in front of the first loud moment. A soft beginning is in there. */
const BEFORE = seconds(1.5);
/** Speech is this many times louder than the room, and never quieter than the least. */
const ABOVE_ROOM = 1.5;
const LEAST = 0.004;
/** The room is as loud as its quietest moment in this long. */
const ROOM = seconds(4);
/** He may start before the room was ever quiet. For this long it counts as no louder than this. */
const SETTLING = seconds(1);
const QUIET_ROOM = 0.01;

/**
 * Finds where one phrase ends and the next begins, while he goes on talking. Loudness only says where to
 * cut. Phrases touch each other and keep the quiet around the words, because in a noisy room the end of a
 * sentence is quieter than the room, and the listening model makes nothing of silence.
 */
export class Phrases {
  private rest = new Int16Array(0);
  /** How loud each window has been since the last phrase ended. */
  private levels: number[] = [];
  /** Which of them were louder than the room. */
  private isLoud: boolean[] = [];
  /** The first of those windows, counted from the start of the memo. */
  private first: number;
  /** Up to the first whole window somebody has listened already. */
  private skip: number;
  /** The last few windows, squared, and how loud it was at each lately. */
  private latest: number[] = [];
  private recent: number[] = [];
  /** Loud windows in this phrase, and the last of them. */
  private loud = 0;
  private lastLoud = 0;

  /** `from` is where to go on in a memo that was cut off, in samples. `cut` can change while he talks. */
  constructor(from = 0, public cutAt: Cut = DRAFT) {
    this.first = Math.ceil(from / WINDOW);
    this.skip = this.first * WINDOW - from;
  }

  /** Whether there was enough of a voice in this phrase to be a word. */
  get isTalking(): boolean {
    return this.loud >= SHORTEST;
  }

  /** Every phrase that ends in this piece. */
  hear(piece: Int16Array): Phrase[] {
    const skipped = Math.min(this.skip, piece.length);
    this.skip -= skipped;
    const sound = new Int16Array(this.rest.length + piece.length - skipped);
    sound.set(this.rest);
    sound.set(piece.subarray(skipped), this.rest.length);
    const found: Phrase[] = [];
    let at = 0;
    for (; at + WINDOW <= sound.length; at += WINDOW) {
      const phrase = this.add(loudness(sound.subarray(at, at + WINDOW)));
      if (phrase) found.push(phrase);
    }
    this.rest = sound.slice(at);
    return found;
  }

  /** He stopped, or the app closed. What is left is the last phrase, if he said anything. */
  finish(): Phrase | undefined {
    return this.loud >= SHORTEST ? this.cut(this.levels.length) : undefined;
  }

  private add(window: number): Phrase | undefined {
    this.latest = [...this.latest, window * window].slice(-SMOOTH);
    const level = Math.sqrt(this.latest.reduce((sum, each) => sum + each, 0) / this.latest.length);
    this.recent.push(level);
    if (this.recent.length > ROOM) this.recent.shift();
    const room = Math.min(...this.recent, this.recent.length < SETTLING ? QUIET_ROOM : 1);
    const now = this.levels.push(level) - 1;
    const isLoud = level > Math.max(LEAST, room * ABOVE_ROOM);
    this.isLoud.push(isLoud);
    if (isLoud) {
      this.loud += 1;
      this.lastLoud = now;
    }
    const hasPaused = this.loud === 0 || now - this.lastLoud >= seconds(this.cutAt.pause);
    if (hasPaused && this.loud >= SHORTEST) return this.cut(this.levels.length);
    if (hasPaused) {
      // Only the room, or a click in it.
      this.loud = 0;
      this.drop(Math.max(0, this.levels.length - BEFORE));
      return undefined;
    }
    return this.levels.length < seconds(this.cutAt.longest) ? undefined : this.cut(this.breath() + 1);
  }

  /** He goes on and on, so it is cut in the middle of his longest pause. Not in the first half, or the next one would soon be as long. */
  private breath(): number {
    let [end, longest, length] = [0, 0, 0];
    for (let at = this.levels.length >> 1; at < this.levels.length; at++) {
      length = this.isLoud[at] ? 0 : length + 1;
      if (length > longest) [end, longest] = [at, length];
    }
    if (longest >= SHORTEST) return end - (longest >> 1);
    // He took none. The quietest moment lately is the likeliest to be between two words.
    const lately = this.levels.slice(-LOOK_BACK);
    return this.levels.length - lately.length + lately.indexOf(Math.min(...lately));
  }

  /** Ends the phrase before this window. */
  private cut(end: number): Phrase {
    const phrase = { from: this.first * WINDOW, to: (this.first + end) * WINDOW };
    this.drop(end);
    // What is left after a cut in the middle of his words is more of them.
    this.loud = this.levels.length;
    this.lastLoud = this.levels.length - 1;
    return phrase;
  }

  private drop(count: number): void {
    this.levels.splice(0, count);
    this.isLoud.splice(0, count);
    this.first += count;
  }
}
