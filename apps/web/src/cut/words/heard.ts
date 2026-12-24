import type { Peaks } from "../../media/loudness";

/** A sound in a cut, in frames. `length` is how long its file is, if that is known. */
export type Sound = { at: number; in: number; frames: number; fps: number; length: number | undefined; peaks: Peaks | undefined };

/** Anything quieter than this part of the loudest moment is the room, and not somebody speaking. */
const QUIET = 0.2;
/** A shorter silence is only a breath, and a shorter noise is no word. In seconds. */
const BREATH = 0.25;
const BLIP = 0.1;
/** Letters a second. Nobody says more, so then the loud moments are not where they speak. */
const FASTEST = 40;

/** The frames of a file in which somebody speaks. Without its waveform that is all of them. */
function speechIn({ in: from, frames, fps, length, peaks }: Sound): number[] {
  if (!peaks) return Array.from({ length: length ?? from + frames }, (_, frame) => frame);
  const { perSecond, values } = peaks;
  const least = values.reduce((most, value) => Math.max(most, value), 0) * QUIET;
  const runs: { from: number; to: number }[] = [];
  values.forEach((value, index) => {
    if (value <= least) return;
    const last = runs.at(-1);
    if (last && index - last.to <= BREATH * perSecond) last.to = index + 1;
    else runs.push({ from: index, to: index + 1 });
  });
  const spoken = runs.filter((run) => run.to - run.from >= BLIP * perSecond);
  const frameOf = (index: number) => Math.floor((index / perSecond) * fps);
  return spoken.flatMap((run) => Array.from({ length: Math.max(1, frameOf(run.to) - frameOf(run.from)) }, (_, frame) => frameOf(run.from) + frame));
}

const isPlayed = ({ in: from, frames }: Sound) => (frame: number) => frame >= from && frame < from + frames;

/** The frames of the cut in which somebody speaks in this sound. */
export function spokenIn(sound: Sound): number[] {
  return speechIn(sound).filter(isPlayed(sound)).map((frame) => frame - sound.in + sound.at);
}

export const framesOf = ({ at, frames }: Pick<Sound, "at" | "frames">): number[] => Array.from({ length: frames }, (_, frame) => at + frame);

/** Whether there is time to say this in these frames. */
export const hasTimeFor = (letters: number, spoken: readonly number[], fps: number): boolean => letters / FASTEST <= spoken.length / fps;

/**
 * The words of a recording that are heard in the part of it that plays. Nobody wrote down when each word
 * was said, so they are spread over the moments when somebody speaks, by how long they are.
 */
export function wordsIn(line: string, sound: Sound): string {
  const words = line.trim().split(/\s+/u).filter(Boolean);
  const speech = speechIn(sound);
  const before = speech.filter((frame) => frame < sound.in).length;
  const inside = speech.filter(isPlayed(sound)).length;
  if (inside === speech.length) return words.join(" ");
  const letters = words.reduce((sum, word) => sum + word.length, 0);
  let said = 0;
  return words
    .filter((word) => {
      const middle = ((said + word.length / 2) / letters) * speech.length;
      said += word.length;
      return middle >= before && middle < before + inside;
    })
    .join(" ");
}
