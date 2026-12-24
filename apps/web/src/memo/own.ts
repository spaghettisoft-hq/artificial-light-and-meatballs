import { RATE } from "./sound";

/** A step of 20 ms, and how much sound is looked at for it. */
const STEP = RATE / 50;
const FRAME = 512;
/** From 200 to 5,000 Hz, narrow where voices differ most. */
const EDGES = [6, 8, 10, 12, 14, 17, 20, 23, 27, 31, 36, 42, 49, 57, 66, 77, 90, 105, 122, 142, 160];
const BANDS = EDGES.length - 1;
/** Its sound comes back over this many steps: over the air, through a wireless speaker, and with the echo of the room. */
const TAIL = 32;
/** Quieter than this ALM plays nothing anybody hears. */
const PLAYS = 0.002;
/**
 * Until it has heard ten seconds of itself, it can't tell the two apart. In a simulated room nearly every
 * mistake was made in that time, and none later.
 */
const LEARNS = 10 * 50;
/** It learns fast at first. */
const QUICK = 100;
/**
 * How much of its sound may come back for him to be told apart from it, which is little with headphones or when
 * the browser takes the echo away. Louder than this, it makes mistakes, and only a press cuts in.
 */
const FAINT = 0.1;
/** A band is his when it is this many times stronger than what ALM and the room can account for. */
const OVER_OWN = 3;
const OVER_ROOM = 3;
/** He is there when this share of the bands is his, in this many of the last steps. A click is shorter. */
const SHARE = 0.3;
const ENOUGH = 5;
const LATELY = 8;
/** What ALM plays can be told here a little later than the microphone hears it. */
const BEHIND = 3;
/** Its last sound is back after this many steps, in a room that isn't known yet: when he presses, and when a line just ends. */
const SOON = 6;
const LATER = 16;
/** What plays stops well within this when he is heard. */
const GOES_ON = 25;
/** What came just before he was clearly there is his too: a soft first syllable. */
const BEFORE = 18;

type Around = {
  /** He talks over it. */
  onHim: () => void;
  /** Whether ALM plays something, and whether that is something it can't listen in on. */
  isAloud: () => boolean;
  isUnknown: () => boolean;
};

/** What is known about a room and the speakers in it. It outlives a microphone. */
export class Room {
  /** How much comes back in each band, for each step it is late. */
  readonly back: Float32Array[] = Array.from({ length: TAIL }, () => new Float32Array(BANDS));
  /** How strong each band is when nobody makes a sound, and all of them together. */
  readonly bands = new Float32Array(BANDS).fill(1e-4);
  level = 0.001;
  /** For how many steps it has heard ALM in there. */
  learned = 0;

  /** The sound takes another way now. */
  forget(): void {
    this.learned = 0;
    for (const back of this.back) back.fill(0);
  }

  /** How much of ALM comes back, in the middle one of the bands. */
  get share(): number {
    const all = Array.from({ length: BANDS }, (_, band) => this.back.reduce((sum, back) => sum + back[band]!, 0));
    return all.sort((a, b) => a - b)[BANDS >> 1]!;
  }

  /** After how many steps of silence the last of it has come back. When he pressed to be heard it is less, and a little of it may stay. */
  lastsFor(isCut: boolean): number {
    if (this.learned < QUICK) return isCut ? SOON : LATER;
    const sums = this.back.map((back) => back.reduce((sum, band) => sum + band, 0));
    return Math.max(SOON, sums.indexOf(Math.max(...sums)) + 3) + (isCut ? 0 : 5);
  }
}

/**
 * Keeps ALM's own voices out of what he says. The browser takes most of an echo away and never all of it.
 * It hears what ALM plays, learns how that comes back in each band, and so knows what the microphone has
 * to hear when he is silent. Whatever is well above that is him. The rest becomes the sound of the room,
 * and so does everything until it has learned enough, when too much comes back, or while something plays
 * that it can't listen in on.
 * The number of samples stays the same, and so do all times.
 */
export class OwnVoice {
  private readonly mic = new Bands();
  private readonly own = new Bands();
  private rest = new Int16Array(0);
  /** What each source has played, and the microphone wasn't looked at for yet. */
  private readonly played = new Map<object, Int16Array>();
  private early: Int16Array[] = [];
  /** What ALM played in the last steps, the newest first. */
  private readonly past: Float32Array[] = Array.from({ length: TAIL }, () => new Float32Array(BANDS));
  /** Not handed on yet, because it may turn out to be the beginning of his word. */
  private held: Int16Array[] = [];
  private latest: boolean[] = [];
  private isHis = true;
  /** Whether ALM is heard now, and he isn't. */
  isOver = false;

  /** He pressed something to be heard. */
  private isCut = false;
  /** For how many steps ALM has gone on since he was there. */
  private since = 0;
  /** For how many steps it has made no sound, and whether the last one was something it can't listen in on. */
  private silent = Number.POSITIVE_INFINITY;
  private wasUnknown = false;
  /** Its last sound has faded, and since then all of it is his. */
  private isOpen = true;

  constructor(
    private readonly room: Room,
    private readonly around: Around,
  ) {}

  /** He wants to be heard, and what played was told to stop. As soon as its last sound has come back, all of it is his. */
  cutIn(): void {
    this.isCut = true;
  }

  /** What ALM plays, as it plays. */
  play(source: object, samples: Int16Array): void {
    this.played.set(source, joined([this.played.get(source) ?? new Int16Array(0), samples]));
  }

  hear(samples: Int16Array): Int16Array<ArrayBuffer> {
    const sound = joined([this.rest, samples]);
    const out: Int16Array[] = [];
    let at = 0;
    const isAloud = this.around.isAloud() || this.held.length > 0;
    for (; at + STEP <= sound.length; at += STEP) {
      this.early.push(sound.slice(at, at + STEP));
      while (this.early.length > (isAloud ? BEHIND : 0)) out.push(...this.step(this.early.shift() as Int16Array));
    }
    this.rest = sound.slice(at);
    return joined(out);
  }

  /** He stopped. What is held is his only if he was talking. */
  finish(): Int16Array<ArrayBuffer> {
    const left = this.early.splice(0).flatMap((each) => this.step(each));
    const last = joined([...left, ...this.held.map((each) => this.quiet(each)), this.isOver ? this.quiet(this.rest) : this.rest]);
    this.held = [];
    this.rest = new Int16Array(0);
    return last;
  }

  private step(sound: Int16Array): Int16Array[] {
    const his = this.mic.of(sound);
    const now = this.past.pop() as Float32Array;
    now.set(this.own.of(this.next()));
    this.past.unshift(now);
    const before = this.silent;
    const isUnknown = this.around.isUnknown();
    const isTold = now.some((band) => band > PLAYS);
    if (isUnknown || isTold) this.wasUnknown = isUnknown;
    this.silent = isUnknown || isTold ? 0 : before + 1;
    this.isOpen = this.silent > 0 && (this.isOpen || this.silent >= this.room.lastsFor(this.isCut));
    if (this.isOpen) return this.alone(sound, his);

    this.settle(before);
    const expected = this.expected();
    let over = 0;
    for (let band = 0; band < BANDS; band++) if (his[band]! > OVER_OWN * expected[band]! + OVER_ROOM * this.room.bands[band]!) over += 1;
    const canTell = this.room.learned >= LEARNS && !this.wasUnknown && this.room.share < FAINT;
    const isLouder = canTell && over >= SHARE * BANDS;
    this.latest = [...this.latest, isLouder].slice(-LATELY);
    // Never from him, or it would take his voice for its own.
    if (!isLouder && !this.wasUnknown && !this.isHis) this.learn(his, expected);
    if (!this.isHis && this.latest.filter(Boolean).length >= ENOUGH) {
      this.isHis = true;
      this.since = 0;
      this.around.onHim();
    }
    this.isOver = !this.isHis;
    if (this.isHis) return [...this.held.splice(0), sound];
    this.held.push(sound);
    return this.held.length > BEFORE ? this.held.splice(0, 1).map((each) => this.quiet(each)) : [];
  }

  /** The next step of everything that plays. */
  private next(): Int16Array {
    const all = new Int16Array(STEP);
    for (const [source, sound] of this.played) {
      if (sound.length < STEP) continue;
      for (let at = 0; at < STEP; at++) all[at] = Math.max(-32_768, Math.min(32_767, all[at]! + sound[at]!));
      // Two sound cards never run at quite the same speed. What it is behind by is dropped.
      this.played.set(source, sound.slice(sound.length > (6 + BEHIND) * STEP ? sound.length - (2 + BEHIND) * STEP : STEP));
    }
    return all;
  }

  /** A new line begins, or this one didn't stop for him. Then it isn't his any more. `before` is how long ALM was silent. */
  private settle(before: number): void {
    if (!this.isHis) return;
    if (this.silent === 0) this.since += 1;
    if (this.latest.length > 0 && this.since <= GOES_ON && !(this.silent === 0 && before >= 3)) return;
    this.isHis = false;
    this.latest = [];
  }

  /** ALM is silent, so everything is his or the room's. */
  private alone(sound: Int16Array, bands: Float32Array): Int16Array[] {
    // He may speak as he presses. From when ALM fell silent all is kept then, with the end of its last sound in it.
    const isAfter = this.held.length - (this.isCut ? this.silent : 0);
    const held = this.isHis ? this.held : this.held.map((each, at) => (at < isAfter ? this.quiet(each) : each));
    this.held = [];
    this.isOver = false;
    this.isHis = true;
    this.latest = [];
    this.isCut = false;
    for (let band = 0; band < BANDS; band++) {
      const [is, now] = [this.room.bands[band]!, bands[band]!];
      // On average, and up only slowly for what may be his voice, because he talks more than a room changes.
      this.room.bands[band] = Math.max(1e-5, now < 3 * is ? is * 0.95 + now * 0.05 : is * 1.02);
    }
    const level = Math.sqrt(sound.reduce((sum, each) => sum + each * each, 0) / sound.length) / 32_768;
    this.room.level = Math.max(1e-5, level < this.room.level ? this.room.level * 0.8 + level * 0.2 : this.room.level * 1.01);
    return [...held, sound];
  }

  private expected(): Float32Array {
    const all = new Float32Array(BANDS);
    for (let late = 0; late < TAIL; late++) {
      const [past, back] = [this.past[late]!, this.room.back[late]!];
      for (let band = 0; band < BANDS; band++) all[band]! += past[band]! * back[band]!;
    }
    return all;
  }

  private learn(his: Float32Array, expected: Float32Array): void {
    if (this.past[0]!.some((band) => band > PLAYS)) this.room.learned += 1;
    const speed = this.room.learned < QUICK ? 0.5 : 0.12;
    for (let band = 0; band < BANDS; band++) {
      let power = 1e-6;
      for (const past of this.past) power += past[band]! ** 2;
      const wrong = Math.max(0, his[band]! - this.room.bands[band]!) - expected[band]!;
      // Later on much more than it knows is more likely the beginning of his word than its own sound.
      const next = this.room.learned < QUICK ? wrong : Math.min(wrong, expected[band]! + this.room.bands[band]!);
      for (let late = 0; late < TAIL; late++) {
        const back = this.room.back[late]!;
        back[band] = Math.max(0, back[band]! + (speed * next * this.past[late]![band]!) / power);
      }
    }
  }

  /** As loud as the room is, because silence would make the room itself sound like somebody. */
  private quiet(sound: Int16Array): Int16Array {
    const size = this.room.level * 32_767 * Math.sqrt(3);
    return Int16Array.from(sound, () => Math.round((Math.random() * 2 - 1) * size));
  }
}

const WINDOW = Float32Array.from({ length: FRAME }, (_, at) => 0.5 - 0.5 * Math.cos((2 * Math.PI * at) / FRAME));

/** How strong each band is, step by step. */
class Bands {
  private readonly last = new Float32Array(FRAME);
  private readonly re = new Float32Array(FRAME);
  private readonly im = new Float32Array(FRAME);

  of(sound: Int16Array): Float32Array {
    this.last.copyWithin(0, STEP);
    for (let at = 0; at < STEP; at++) this.last[FRAME - STEP + at] = (sound[at] ?? 0) / 32_768;
    for (let at = 0; at < FRAME; at++) {
      this.re[at] = this.last[at]! * WINDOW[at]!;
      this.im[at] = 0;
    }
    transform(this.re, this.im);
    return Float32Array.from({ length: BANDS }, (_, band) => {
      let sum = 0;
      for (let at = EDGES[band]!; at < EDGES[band + 1]!; at++) sum += this.re[at]! ** 2 + this.im[at]! ** 2;
      return Math.sqrt(sum) / (FRAME / 4);
    });
  }
}

/** The usual fast Fourier transform, in place. The length is a power of two. */
function transform(re: Float32Array, im: Float32Array): void {
  const count = re.length;
  for (let at = 1, to = 0; at < count; at++) {
    let bit = count >> 1;
    for (; to & bit; bit >>= 1) to ^= bit;
    to ^= bit;
    if (at < to) [re[at], re[to], im[at], im[to]] = [re[to]!, re[at]!, im[to]!, im[at]!];
  }
  for (let size = 2; size <= count; size *= 2) {
    const angle = (-2 * Math.PI) / size;
    for (let from = 0; from < count; from += size) {
      for (let at = 0; at < size / 2; at++) {
        const [cos, sin] = [Math.cos(angle * at), Math.sin(angle * at)];
        const [a, b] = [from + at, from + at + size / 2];
        const [x, y] = [re[b]! * cos - im[b]! * sin, re[b]! * sin + im[b]! * cos];
        re[b] = re[a]! - x;
        im[b] = im[a]! - y;
        re[a]! += x;
        im[a]! += y;
      }
    }
  }
}

function joined(pieces: readonly Int16Array[]): Int16Array<ArrayBuffer> {
  const all = new Int16Array(pieces.reduce((sum, { length }) => sum + length, 0));
  let at = 0;
  for (const piece of pieces) {
    all.set(piece, at);
    at += piece.length;
  }
  return all;
}
