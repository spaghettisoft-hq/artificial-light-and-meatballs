// @vitest-environment node
import { expect, it, vi } from "vitest";
import { OwnVoice, Room } from "./own";
import { loudness, RATE } from "./sound";

let seed = 11;
const chance = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32;

/** Somebody who says syllables: a tone with overtones, some of them strong as in a vowel, that comes and goes. */
function voice(seconds: number, pitch: number, level: number): Float32Array {
  const out = new Float32Array(seconds * RATE);
  for (let at = 0; at < out.length; ) {
    const length = Math.floor((0.12 + chance() * 0.16) * RATE);
    const [low, high, tone] = [300 + chance() * 500, 1000 + chance() * 1500, pitch * (0.9 + chance() * 0.25)];
    for (let step = 0; step < length && at + step < out.length; step++) {
      let sum = 0;
      for (let over = 1; over * tone < 3500; over++) {
        const hertz = over * tone;
        sum += Math.sin((2 * Math.PI * hertz * step) / RATE) * (Math.exp(-(((hertz - low) / 150) ** 2)) + 0.5 * Math.exp(-(((hertz - high) / 250) ** 2)) + 0.02);
      }
      out[at + step] = sum * level * Math.sin((Math.PI * step) / length);
    }
    at += length + Math.floor(chance() * 0.06 * RATE);
  }
  return out;
}
const whole = (sound: Float32Array) => Int16Array.from(sound, (each) => Math.max(-32_768, Math.min(32_767, each * 32_768)));

/** A room: what is played comes back later and quieter, with him and a little noise. */
function room({ own, him, back = 0.3, lateMs = 90 }: { own?: Float32Array; him?: Float32Array; back?: number; lateMs?: number }): Int16Array {
  const late = (lateMs * RATE) / 1000;
  const length = Math.max((own?.length ?? 0) + RATE, him?.length ?? 0);
  return whole(Float32Array.from({ length }, (_, at) => (own?.[at - late] ?? 0) * back + (own?.[at - late - 900] ?? 0) * back * 0.4 + (him?.[at] ?? 0) + (chance() - 0.5) * 0.004));
}

function setUp() {
  const onHim = vi.fn();
  const around = { isAloud: false, isUnknown: false };
  const known = new Room();
  const open = () => new OwnVoice(known, { onHim, isAloud: () => around.isAloud, isUnknown: () => around.isUnknown });
  const voices = open();
  /** Plays and hears in the pieces they really come in. */
  const run = (mic: Int16Array, own?: Float32Array): Int16Array => {
    around.isAloud = own !== undefined;
    const played = own && whole(own);
    const out: number[] = [];
    for (let at = 0; at < mic.length; at += 683) {
      out.push(...voices.hear(mic.subarray(at, at + 683)));
      // Told a little after the microphone has it.
      if (played) voices.play(around, Int16Array.from({ length: 683 }, (_, step) => played[at + step] ?? 0));
    }
    out.push(...voices.finish());
    return Int16Array.from(out);
  };
  return { onHim, around, voices, known, open, run };
}

it("changes nothing while ALM is silent", () => {
  const { run, onHim } = setUp();
  const mic = room({ him: voice(3, 110, 0.2) });
  expect(run(mic)).toEqual(mic);
  expect(onHim).not.toHaveBeenCalled();
});

it("never takes ALM for him, from its first line on", () => {
  for (const back of [0.01, 0.3, 0.8]) {
    const { run, onHim } = setUp();
    run(room({}));
    for (let line = 0; line < 12; line++) {
      const own = voice(3, 190, 0.3);
      const mic = room({ own, back });
      const out = run(mic, own);
      expect(out).toHaveLength(mic.length);
      expect(loudness(out)).toBeLessThan(0.004);
    }
    expect(onHim).not.toHaveBeenCalled();
  }
});

it("hears him over ALM once it knows the room, from his first syllable", () => {
  const { run, onHim } = setUp();
  run(room({}));
  for (let line = 0; line < 6; line++) {
    const own = voice(3, 190, 0.3);
    run(room({ own, back: 0.05 }), own);
  }
  expect(onHim).not.toHaveBeenCalled();
  const own = voice(4, 190, 0.3);
  const starts = 1.5 * RATE;
  const him = new Float32Array(4 * RATE);
  him.set(voice(2.5, 105, 0.3), starts);
  const mic = room({ own, him, back: 0.05 });
  const out = run(mic, own);
  expect(onHim).toHaveBeenCalled();
  expect(loudness(out.subarray(0, starts - 0.3 * RATE))).toBeLessThan(0.004);
  expect(out.subarray(starts, 3.9 * RATE)).toEqual(mic.subarray(starts, 3.9 * RATE));
});

it("goes on hearing him after he has talked over it many times", () => {
  const { run, onHim, known } = setUp();
  run(room({}));
  for (let line = 0; line < 5; line++) {
    const own = voice(3, 190, 0.3);
    run(room({ own, back: 0.05 }), own);
  }
  for (let time = 1; time <= 12; time++) {
    const own = voice(3, 190, 0.3);
    const him = new Float32Array(4 * RATE);
    // Quieter each time, so some of it is not clearly his.
    him.set(voice(2.5, 105, 0.3 / (1 + (time % 4))), RATE);
    onHim.mockClear();
    run(room({ own, him, back: 0.05 }), own);
    expect(onHim, `time ${time}`).toHaveBeenCalled();
    expect(known.share).toBeLessThan(0.1);
  }
});

it("doesn't guess where most of its sound comes back", () => {
  const { run, onHim } = setUp();
  run(room({}));
  for (let line = 0; line < 8; line++) {
    const own = voice(3, 190, 0.3);
    run(room({ own, back: 0.8, ...(line > 5 && { him: voice(3, 105, 0.3) }) }), own);
  }
  expect(onHim).not.toHaveBeenCalled();
});

it("hears nobody while something plays that it can't listen in on, or before it knows the room", () => {
  const { run, onHim, around } = setUp();
  const him = voice(2, 105, 0.3);
  const own = voice(2, 190, 0.3);
  expect(loudness(run(room({ own, him }), own))).toBeLessThan(0.004);
  around.isUnknown = true;
  expect(loudness(run(room({ him })))).toBeLessThan(0.004);
  around.isUnknown = false;
  expect(onHim).not.toHaveBeenCalled();
  expect(loudness(run(room({ him }))), "ALM is silent again.").toBeGreaterThan(0.01);
});

/** ALM's line stops after `stops` seconds, as when he presses something, and he begins right after. */
function cutLine(stops: number, back: number) {
  const own = voice(3, 190, 0.3).map((each, at) => (at < stops * RATE ? each : 0));
  const him = new Float32Array(4 * RATE);
  him.set(voice(2, 105, 0.3), (stops + 0.08) * RATE);
  return { own, mic: room({ own, him, back }) };
}

it.each([0.05, 0.8])("has all he says after a press, before it knows the room too, with %s of it coming back", (back) => {
  const { voices, around } = setUp();
  const { own, mic } = cutLine(1, back);
  const played = whole(own);
  around.isAloud = true;
  const out: number[] = [];
  for (let at = 0; at < mic.length; at += 683) {
    if (at > RATE && around.isAloud) {
      around.isAloud = false;
      voices.cutIn();
    }
    out.push(...voices.hear(mic.subarray(at, at + 683)));
    voices.play(around, Int16Array.from({ length: 683 }, (_, step) => played[at + step] ?? 0));
  }
  out.push(...voices.finish());
  expect(loudness(Int16Array.from(out.slice(0, RATE)))).toBeLessThan(0.004);
  expect(out.slice(1.08 * RATE, 3 * RATE)).toEqual([...mic.subarray(1.08 * RATE, 3 * RATE)]);
});

it("doesn't take the next line for him when it comes right after he cut in", () => {
  const { voices, around } = setUp();
  const [first, second] = [voice(1, 190, 0.3), voice(3, 190, 0.3)];
  const own = new Float32Array(4.5 * RATE);
  own.set(first);
  own.set(second, 1.3 * RATE);
  const [mic, played] = [room({ own }), whole(own)];
  around.isAloud = true;
  const out: number[] = [];
  for (let at = 0; at < mic.length; at += 683) {
    if (at > RATE && at <= RATE + 683) voices.cutIn();
    out.push(...voices.hear(mic.subarray(at, at + 683)));
    voices.play(around, Int16Array.from({ length: 683 }, (_, step) => played[at + step] ?? 0));
  }
  expect(loudness(Int16Array.from(out.slice(1.4 * RATE)))).toBeLessThan(0.004);
});

it("keeps what two microphones hear apart, when he goes right on after he stopped", () => {
  const { around, open } = setUp();
  around.isAloud = true;
  const [before, after] = [open(), open()];
  const [one, two] = [Int16Array.from({ length: 160 }, () => 11), Int16Array.from({ length: 160 }, () => 22)];
  expect([before.hear(one).length, after.hear(two).length]).toEqual([0, 0]);
  expect([...before.finish()]).toEqual([...one]);
  expect([...after.finish()]).toEqual([...two]);
});

it.each(["known", "unknown"])("keeps the end of a line out when it just ends, and has him soon after, with a source that is %s", (what) => {
  const { voices, around } = setUp();
  const own = voice(1, 190, 0.3);
  const him = new Float32Array(3.5 * RATE);
  him.set(voice(2, 105, 0.3), 1.5 * RATE);
  const [mic, played] = [room({ own, him, back: 0.5, lateMs: 200 }), whole(own)];
  const out: number[] = [];
  for (let at = 0; at < mic.length; at += 683) {
    around.isAloud = at < RATE;
    around.isUnknown = what === "unknown" && at < RATE;
    out.push(...voices.hear(mic.subarray(at, at + 683)));
    if (what === "known") voices.play(around, Int16Array.from({ length: 683 }, (_, step) => played[at + step] ?? 0));
  }
  expect(loudness(Int16Array.from(out.slice(0, 1.25 * RATE)))).toBeLessThan(0.004);
  expect(out.slice(1.5 * RATE, 2.9 * RATE)).toEqual([...mic.subarray(1.5 * RATE, 2.9 * RATE)]);
});
