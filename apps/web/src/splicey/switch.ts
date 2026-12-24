import { useSyncExternalStore } from "react";
import { keepLocal, readLocal } from "../store/local";

/** He is always there. Only a device where the director turned him off is without him, and it stays that way. */
const KEY = "alm.splicey.on";
const listeners = new Set<() => void>();

const isOn = (): boolean => readLocal(KEY) !== "off";

export function turnSplicey(on: boolean): void {
  keepLocal(KEY, on ? "on" : "off");
  for (const listener of [...listeners]) listener();
}

export const useSpliceyOn = (): boolean => useSyncExternalStore(
  (listener) => {
    listeners.add(listener);
    return () => listeners.delete(listener);
  },
  isOn,
);
