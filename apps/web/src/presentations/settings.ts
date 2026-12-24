import { useSyncExternalStore } from "react";
import { Emitter } from "../player/emitter";

/** How he likes to read. Kept on this device, because another one is another distance away. */
export type Settings = {
  /** Pixels. */
  size: number;
  wordsPerMinute: number;
  mirror: boolean;
  pictures: boolean;
  /** The words roll by at his speed, instead of waiting for a click. */
  rolls: boolean;
};

const KEY = "alm.prompter";
const USUAL: Settings = { size: 58, wordsPerMinute: 140, mirror: false, pictures: true, rolls: false };
const LIMITS = { size: [28, 120], wordsPerMinute: [80, 220] } as const;

const changes = new Emitter<void>();
let now: Settings = load();

function load(): Settings {
  try {
    return { ...USUAL, ...(JSON.parse(localStorage.getItem(KEY) ?? "{}") as Partial<Settings>) };
  } catch {
    return USUAL;
  }
}

export const settings = (): Settings => now;
export const useSettings = (): Settings => useSyncExternalStore(changes.on, settings);

export function setSettings(change: Partial<Settings>): void {
  now = { ...now, ...change };
  try {
    localStorage.setItem(KEY, JSON.stringify(now));
  } catch {
    // It lasts until the window closes.
  }
  changes.emit();
}

export function nudge(what: keyof typeof LIMITS, by: number): void {
  const [least, most] = LIMITS[what];
  setSettings({ [what]: Math.min(most, Math.max(least, now[what] + by)) });
}
