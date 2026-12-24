/** Frame rates that cameras and editors use. */
const STANDARD = [24000 / 1001, 24, 25, 30000 / 1001, 30, 48, 50, 60000 / 1001, 60];

/** Turns `24000/1001` into a number. */
export function parseRate(rate: string | undefined): number | undefined {
  const [top, bottom = 1] = (rate ?? "").split("/").map(Number);
  const value = Number(top) / Number(bottom);
  return Number.isFinite(value) && value > 0 ? value : undefined;
}

/** The exact fraction FFmpeg needs. 23.976 means 24000/1001, not 2997/125. */
export function rateText(fps: number): string {
  const whole = Math.round(fps);
  if (Math.abs(fps - whole) < 1e-3) return String(whole);
  const ntsc = Math.round(fps * 1.001);
  if (Math.abs(fps - (ntsc * 1000) / 1001) < 5e-3) return `${ntsc * 1000}/1001`;
  return `${Math.round(fps * 1000)}/1000`;
}

/**
 * The even rate to read a file at. A steady file says it outright. A phone drops frames in low
 * light, which lowers the average but not the rate it was aiming for.
 */
export function chooseRate(nominal: number | undefined, average = nominal ?? 24): number {
  const nearest = (fps: number): number =>
    STANDARD.reduce((best, rate) => (Math.abs(rate - fps) < Math.abs(best - fps) ? rate : best));
  if (nominal === undefined) return nearest(average);
  const isSteady = Math.abs(nominal - average) / average < 0.03;
  const isCameraRate = Math.abs(nearest(nominal) - nominal) < 0.001;
  const dropsSome = nominal > average && nominal < average * 1.5;
  return isSteady || (isCameraRate && dropsSome) ? nominal : nearest(average);
}
