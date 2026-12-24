/** Splicey presses something for the director. `limit` is what that may cost in centicredits, which the director knew before he said it, and `words` are what he said. */
export type Pressing = { limit: number; words: string };

let now: Pressing | undefined;

/**
 * Whether it is Splicey who presses, for whoever sends money out. It is only there while the press itself runs, so
 * ask before you wait for anything. When the director presses with his own finger there is nothing, and no limit but the
 * price he sees.
 */
export const pressingNow = (): Pressing | undefined => now;

export function pressAs(pressing: Pressing, press: () => void): void {
  now = pressing;
  try {
    press();
  } finally {
    now = undefined;
  }
}
