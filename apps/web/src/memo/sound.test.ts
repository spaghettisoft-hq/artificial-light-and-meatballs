// @vitest-environment node
import { expect, it } from "vitest";
import { DRAFT, Phrases, type Phrase, THOUGHT } from "./phrases";
import { RATE, Resampler } from "./sound";

const tone = (hertz: number, seconds: number, rate: number) => Float32Array.from({ length: seconds * rate }, (_, index) => 0.5 * Math.sin((2 * Math.PI * hertz * index) / rate));

/** How much of a tone is in there, from 0 to 1. */
function strength(samples: Int16Array, hertz: number): number {
  let [real, imaginary] = [0, 0];
  samples.forEach((sample, index) => {
    const angle = (2 * Math.PI * hertz * index) / RATE;
    real += sample * Math.cos(angle);
    imaginary += sample * Math.sin(angle);
  });
  return (2 * Math.hypot(real, imaginary)) / samples.length / 32_767;
}

it.each([48_000, 44_100, 16_000, 24_000])("brings a microphone's %i samples a second down to what the model wants", (rate) => {
  const sound = tone(440, 1, rate);
  const whole = new Resampler(rate).next(sound);
  expect(Math.abs(whole.length - RATE)).toBeLessThan(20);
  expect(strength(whole, 440)).toBeCloseTo(0.5, 1);
  // The same in pieces of any size, without a click where they meet.
  const resampler = new Resampler(rate);
  const pieces: number[] = [];
  for (let at = 0, size = 1; at < sound.length; at += size, size = (size * 7) % 977) pieces.push(...resampler.next(sound.subarray(at, at + size)));
  expect(pieces.slice(0, whole.length)).toEqual([...whole].slice(0, pieces.length));
  // What the new rate can't hold is gone, and hasn't turned into another sound.
  if (rate === 48_000) expect(strength(new Resampler(rate).next(tone(11_000, 1, rate)), 5_000)).toBeLessThan(0.01);
});

/** Somebody talking, in seconds of voice and of pause by turns, over a room this loud. */
function talk(turns: number[], room = 20): Int16Array {
  let seed = 5;
  const noise = () => (((seed = (seed * 16_807) % 2_147_483_647) / 2_147_483_647) * 2 - 1) * room;
  return Int16Array.from(turns.flatMap((length, turn) =>
    Array.from({ length: length * RATE }, (_, index) => noise() + (turn % 2 === 0 ? 4000 * Math.sin(index / 9) * (0.6 + 0.4 * Math.sin(index / 700)) : 0))));
}

function phrasesIn(sound: Int16Array, piece = 2000, cut = DRAFT): Phrase[] {
  const phrases = new Phrases(0, cut);
  const found: Phrase[] = [];
  for (let at = 0; at < sound.length; at += piece) found.push(...phrases.hear(sound.subarray(at, at + piece)));
  const last = phrases.finish();
  return last ? [...found, last] : found;
}

it("ends a phrase at a pause, and not in a breath", () => {
  const found = phrasesIn(talk([2, 1, 1, 0.2, 1, 1]));
  expect(found).toHaveLength(2);
  expect(found[0]?.from).toBe(0);
  expect(found[0]?.to).toBeGreaterThan(2 * RATE);
  // The first word after a pause is in there from its first moment.
  expect(found[1]?.from).toBeLessThan(3 * RATE);
  expect(phrasesIn(talk([2, 1, 1, 0.2, 1, 1]), 313)).toEqual(found);
});

it("leaves nothing out between two phrases, also in a loud room", () => {
  const found = phrasesIn(talk([1, 0.8, 1, 0.8, 1, 0.8], 900));
  expect(found.length).toBeGreaterThan(1);
  for (const [index, { from }] of found.entries()) if (index > 0) expect(from).toBe(found[index - 1]?.to);
});

it("shows words to somebody who never pauses", () => {
  const found = phrasesIn(talk([25]));
  expect(found.length).toBeGreaterThan(2);
  for (const { from, to } of found) expect(to - from).toBeLessThanOrEqual(9 * RATE);
  expect(found.at(-1)?.to).toBeGreaterThan(24.9 * RATE);
});

it("cuts a very long thought in its longest pause, but not in its first half", () => {
  const found = phrasesIn(talk([10, 1.3, 20, 0.9, 5, 0.3, 30, 2]), 2000, THOUGHT).map(({ from, to }) => [from / RATE, to / RATE]);
  expect(found).toHaveLength(2);
  expect(found[0]?.[1]).toBeGreaterThan(31.3);
  expect(found[0]?.[1]).toBeLessThan(32.2);
  expect(found[1]?.[0]).toBe(found[0]?.[1]);
});

it("has nothing to say about an empty room or a click", () => {
  expect(phrasesIn(talk([0, 5]))).toEqual([]);
  expect(phrasesIn(talk([0, 2, 0.01, 3]))).toEqual([]);
});
