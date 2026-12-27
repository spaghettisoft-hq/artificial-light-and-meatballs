/*
 * Finds the beat in any music, whoever made it, and brings cuts and a tempo together with it. It is only sums over samples: no model, no
 * network, the same answer each time. `tempo.ts` has the one part that needs FFmpeg.
 */

export type Beats = {
  bpm: number;
  /** When each beat is, from the start of the file. */
  beatsSec: readonly number[];
  /** From 0 to 1. Under `SURE` there is no beat that anybody would tap along to. */
  confidence: number;
};
export const SURE = 0.3;

type Mono = { samples: Float32Array; rate: number };

/** How many looks a second. Fine enough for a frame, and the sums stay small. */
const LOOKS = 100;
const SLOWEST = 60;
const FASTEST = 200;
/** Where most music is. A tempo and twice that tempo fit the same beats, and this decides between them. */
const USUAL = 120;
/** Music with fewer beats than this says nothing about its tempo. */
const FEWEST = 4;

export function findBeats(sound: Mono): Beats {
  const flux = onsets(sound);
  const nothing: Beats = { bpm: 0, beatsSec: [], confidence: 0 };
  if (flux.length < (FEWEST * LOOKS * 60) / FASTEST || !flux.some((one) => one > 0)) return nothing;
  const { lag, strength } = tempoOf(flux);
  if (lag === 0) return nothing;
  const beats = track(flux, lag);
  if (beats.length < FEWEST) return nothing;
  // A straight line through all of them is truer than the space between any two.
  const { every, first } = line(beats);
  // How much of what happens is on a beat, next to how much would be by chance.
  const near = (at: number): number => Math.max(flux[at - 1] ?? 0, flux[at] ?? 0, flux[at + 1] ?? 0);
  const on = mean(beats.map((at) => near(Math.round(at)))) || 0;
  const between = mean(beats.map((at) => near(Math.round(at + lag / 2)))) || 0;
  const contrast = on > 0 ? Math.max(0, 1 - between / on) : 0;
  const steady = Math.max(0, 1 - (4 * mean(beats.map((at, index) => Math.abs(at - (first + every * index))))) / every);
  const seconds = sound.samples.length / sound.rate;
  return {
    bpm: Math.round(((60 * LOOKS) / every) * 100) / 100,
    beatsSec: beats.map((at) => Math.round(((at + 0.5) / LOOKS) * 1000) / 1000).filter((at) => at < seconds),
    confidence: Math.round(Math.min(1, Math.max(0, strength) * contrast * steady) * 100) / 100,
  };
}

/** How many looks go into one level. A deep note takes longer than a look for a single wave, and would seem to come and go. */
const AROUND = 3;
/** How much a quiet sound counts next to the loudest one. More hears a brush, and takes a hat between two beats for one. */
const QUIET = 100;
/** Smaller steps than this are the waves of a held note and no new one. */
const NOTHING_NEW = 0.03;

/**
 * How much louder it gets at each look, over what is usual around it. The low, the middle and the high part count apart, so a drum is
 * heard under a singer.
 */
function onsets({ samples, rate }: Mono): Float32Array {
  const looks = Math.floor((samples.length / rate) * LOOKS);
  const bands = [new Float32Array(looks), new Float32Array(looks), new Float32Array(looks)] as const;
  const [low, high] = [150, 2_500].map((hertz) => 1 - Math.exp((-2 * Math.PI * hertz) / rate)) as [number, number];
  let [slow, fast] = [0, 0];
  for (let look = 0; look < looks; look++) {
    const [from, to] = [Math.round((look * rate) / LOOKS), Math.round(((look + 1) * rate) / LOOKS)];
    let [a, b, c] = [0, 0, 0];
    for (let at = from; at < to; at++) {
      const value = samples[at] ?? 0;
      slow += low * (value - slow);
      fast += high * (value - fast);
      a += slow ** 2;
      b += (fast - slow) ** 2;
      c += (value - fast) ** 2;
    }
    const count = Math.max(1, to - from);
    [bands[0][look], bands[1][look], bands[2][look]] = [a / count, b / count, c / count];
  }
  const loudest = bands.reduce((most, band) => band.reduce((one, other) => Math.max(one, other), most), 0);
  const flux = new Float32Array(looks);
  if (loudest < 1e-9) return flux;
  for (const band of bands) {
    const level = (from: number): number => {
      let sum = 0;
      for (let look = from; look < from + AROUND; look++) sum += band[look] ?? 0;
      return Math.log10(1 + (QUIET * sum) / AROUND / loudest);
    };
    for (let look = AROUND; look < looks; look++) {
      const louder = level(look) - level(look - AROUND);
      if (louder > NOTHING_NEW) flux[look] = (flux[look] ?? 0) + louder;
    }
  }
  const around = Math.round(LOOKS / 2);
  const out = new Float32Array(looks);
  let sum = 0;
  for (let look = -around; look < looks; look++) {
    sum += (flux[look + around] ?? 0) - (flux[look - around - 1] ?? 0);
    if (look >= 0) out[look] = Math.max(0, (flux[look] ?? 0) - sum / (2 * around + 1));
  }
  return out;
}

/** The time between two beats, in looks, by how well the music fits itself when it is moved by that much. */
function tempoOf(flux: Float32Array): { lag: number; strength: number } {
  const same = (lag: number): number => {
    let sum = 0;
    for (let at = lag; at < flux.length; at++) sum += (flux[at] ?? 0) * (flux[at - lag] ?? 0);
    return sum / Math.max(1, flux.length - lag);
  };
  // A look is coarse next to a beat, so one that lies between two looks counts from both.
  const soft = flux.map((_, at) => 0.25 * (flux[at - 1] ?? 0) + 0.5 * (flux[at] ?? 0) + 0.25 * (flux[at + 1] ?? 0));
  flux = soft;
  const whole = same(0);
  if (whole <= 0) return { lag: 0, strength: 0 };
  const [shortest, longest] = [Math.floor((60 * LOOKS) / FASTEST), Math.ceil((60 * LOOKS) / SLOWEST)];
  const fits = new Float32Array(longest * 2 + 2);
  for (let lag = Math.floor(shortest / 2); lag < fits.length; lag++) fits[lag] = same(lag) / whole;
  const nearby = (lag: number): number => Math.max(fits[Math.floor(lag) - 1] ?? 0, fits[Math.floor(lag)] ?? 0, fits[Math.floor(lag) + 1] ?? 0);
  let best = { lag: 0, score: 0, strength: 0 };
  for (let lag = shortest; lag <= longest; lag++) {
    const usual = Math.exp(-0.5 * (Math.log2((60 * LOOKS) / lag / USUAL) / 0.9) ** 2);
    const fit = fits[lag] ?? 0;
    // What fits at half the time as well is two beats and not one.
    const score = usual * (fit + 0.5 * nearby(lag * 2) - 0.5 * nearby(lag / 2));
    if (score > best.score) best = { lag, score, strength: fit };
  }
  if (best.lag === 0) return { lag: 0, strength: 0 };
  // The top of the hill lies between two looks.
  const [before, here, after] = [fits[best.lag - 1] ?? 0, fits[best.lag] ?? 0, fits[best.lag + 1] ?? 0];
  const curve = before - 2 * here + after;
  return { lag: best.lag + (curve < 0 ? Math.max(-0.5, Math.min(0.5, (0.5 * (before - after)) / curve)) : 0), strength: best.strength };
}

/** How much a beat that comes early or late counts against it. */
const TIGHT = 100;

/** The beats that are on the most of what happens while they stay the same time apart. */
function track(flux: Float32Array, lag: number): number[] {
  const usual = Math.sqrt(mean([...flux].map((one) => one ** 2))) || 1;
  const best = new Float64Array(flux.length);
  const from = new Int32Array(flux.length).fill(-1);
  for (let at = 0; at < flux.length; at++) {
    let most = 0;
    for (let before = Math.max(0, Math.round(at - 2 * lag)); before <= at - lag / 2; before++) {
      const score = (best[before] ?? 0) - TIGHT * Math.log((at - before) / lag) ** 2;
      if (score > most) [most, from[at]] = [score, before];
    }
    best[at] = most + (flux[at] ?? 0) / usual;
  }
  // The last beat is the best one in the last stretch.
  let last = Math.max(0, flux.length - Math.ceil(lag));
  for (let at = last; at < flux.length; at++) if ((best[at] ?? 0) > (best[last] ?? 0)) last = at;
  const beats: number[] = [];
  for (let at = last; at >= 0; at = from[at] ?? -1) beats.push(at);
  beats.reverse();
  // Before the music starts and after it ends there is nothing to be on.
  const loud = mean(beats.map((at) => flux[at] ?? 0)) * 0.2;
  const isHeard = (at: number): boolean => Math.max(flux[at - 1] ?? 0, flux[at] ?? 0, flux[at + 1] ?? 0) > loud;
  const start = beats.findIndex(isHeard);
  return start < 0 ? [] : beats.slice(start, beats.findLastIndex(isHeard) + 1);
}

/** The straight line that is nearest to all of the beats. */
function line(beats: readonly number[]): { every: number; first: number } {
  const [middle, center] = [(beats.length - 1) / 2, mean(beats)];
  let [top, bottom] = [0, 0];
  beats.forEach((at, index) => {
    top += (index - middle) * (at - center);
    bottom += (index - middle) ** 2;
  });
  const every = top / bottom;
  return { every, first: center - every * middle };
}

const mean = (all: readonly number[]): number => (all.length === 0 ? 0 : all.reduce((sum, one) => sum + one, 0) / all.length);

// ---------------------------------------------------------------------------------------------
// Cuts
// ---------------------------------------------------------------------------------------------

/** Further than this a cut is no longer where the director put it. */
export const MOST_MOVED_SECONDS = 0.25;

export type Snap = { /** The most a cut moves. */ mostSec?: number; /** What is left between two cuts, at the least. */ apartSec?: number };

/**
 * Where each cut goes so that it is on a beat. One with no beat near enough stays, and so does one that would come too close to another.
 * The cuts keep their order, and there are as many as before.
 */
export function snapCutsToBeats(cutsSec: readonly number[], beatsSec: readonly number[], { mostSec = MOST_MOVED_SECONDS, apartSec = 0.25 }: Snap = {}): number[] {
  const beats = beatsSec.toSorted((a, b) => a - b);
  const out: number[] = [];
  cutsSec.forEach((cut, index) => {
    const before = out[index - 1] ?? -Infinity;
    const after = cutsSec[index + 1] ?? Infinity;
    const near = beats.filter((beat) => Math.abs(beat - cut) <= mostSec && beat - before >= apartSec && after - beat >= apartSec);
    out.push(near.reduce((best, beat) => (Math.abs(beat - cut) < Math.abs(best - cut) ? beat : best), near[0] ?? cut));
  });
  return out;
}

// ---------------------------------------------------------------------------------------------
// Tempo
// ---------------------------------------------------------------------------------------------

/** Up to this much faster or slower nobody hears that it was changed. */
export const GENTLE = 0.04;
export const isGentle = (tempo: number): boolean => Math.abs(tempo - 1) <= GENTLE + 1e-9;

/** How much faster the music has to play for one of its beats to be right on this moment, or nothing when no gentle change does that. */
export function tempoToLandOn(momentSec: number, beatsSec: readonly number[]): number | undefined {
  if (momentSec <= 0) return undefined;
  const tempos = beatsSec.map((beat) => beat / momentSec).filter(isGentle);
  if (tempos.length === 0) return undefined;
  const nearest = tempos.reduce((best, tempo) => (Math.abs(tempo - 1) < Math.abs(best - 1) ? tempo : best));
  // The server takes not a hair more than this.
  return Math.min(1 + GENTLE, Math.max(1 - GENTLE, nearest));
}
