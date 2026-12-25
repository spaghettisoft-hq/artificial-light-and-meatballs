import type { Unit } from "../protocol/providers";

/** Splicey presses something for the director. `limit` is what that may cost in hundredths of `unit`, or of a credit without one, which the director knew before he said it, and `words` are what he said. */
export type Pressing = { limit: number; words: string; unit?: Unit | undefined };

/** Whether a press may cost this much. Dollars were never agreed to in credits. */
export const isWithin = ({ limit, unit = "credits" }: Pressing, hundredths: number, of: Unit): boolean => hundredths === 0 || (unit === of && hundredths <= limit);

let now: Pressing | undefined;

/**
 * Whether it is Splicey who presses, for whoever sends money out. It is only there while the press itself runs, so
 * ask before you wait for anything. When the director presses with his own finger there is nothing, and no limit but the
 * price he sees.
 */
export const pressingNow = (): Pressing | undefined => now;

/**
 * For a press from code that may cost nothing, where whoever presses can't run it inside of `pressAs`. Call it from a
 * listener that hears the click first. It lasts until the press itself is over. A press that already has a limit keeps it.
 */
export function pressForNothing(words = ""): void {
  if (now) return;
  const nothing: Pressing = { limit: 0, words };
  now = nothing;
  queueMicrotask(() => {
    if (now === nothing) now = undefined;
  });
}

/** Runs a press under its limit. One inside of another gives the outer one its limit back. */
export function pressAs<T>(pressing: Pressing, press: () => T): T {
  const previous = now;
  now = pressing;
  try {
    return press();
  } finally {
    now = previous;
  }
}
