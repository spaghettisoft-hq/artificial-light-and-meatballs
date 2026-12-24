import type { RunOptions } from "../tool.ts";
import { readStereo } from "./sound.ts";

const PER_SECOND = 100;
const RATE = 16_000;

/** The same shape the player draws: 0 to 255, `perSecond` values a second. */
export type PeaksFile = { perSecond: number; values: number[] };

export async function measurePeaks(file: string, options?: RunOptions): Promise<PeaksFile> {
  const step = (RATE / PER_SECOND) * 2;
  const values: number[] = [];
  let peak = 0;
  let seen = 0;
  const finish = (): void => {
    values.push(Math.min(255, Math.round(peak * 255)));
    peak = seen = 0;
  };
  await readStereo(file, RATE, (samples) => {
    // The louder channel counts, so sound on one side only is not halved.
    for (const sample of samples) {
      peak = Math.max(peak, Math.abs(sample));
      if (++seen === step) finish();
    }
  }, options);
  if (seen > 0) finish();
  return { perSecond: PER_SECOND, values };
}
