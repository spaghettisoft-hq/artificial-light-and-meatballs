import type { Settings } from "../protocol/settings";
import type { ToolSelection } from "../protocol/tools";
import { turnSplicey } from "../splicey/switch";
import type { Store } from "../store";
import { currentTheme, setTheme, type ThemeId, themes } from "../theme/theme";
import { did } from "./undo";

/** A setting for every film, and the way back to the value it had. Two quick changes each go back to their own before. */
export function choose(store: Store, change: Partial<Settings>, said: string): void {
  const now = store.settings.now;
  const before = Object.fromEntries(Object.keys(change).map((key) => [key, now[key as keyof Settings]])) as Partial<Settings>;
  if (Object.entries(change).every(([key, value]) => JSON.stringify(now[key as keyof Settings]) === JSON.stringify(value))) return;
  did({ said, back: () => store.settings.change(before) }, () => store.settings.change(change));
}

/** Which model speaks or listens on the studio's computer. It downloads nothing. */
export function chooseModel(store: Store, change: Partial<ToolSelection>, said: string): void {
  const selection = store.tools.now?.selection;
  if (!selection) return;
  const before = Object.fromEntries(Object.keys(change).map((key) => [key, selection[key as keyof ToolSelection]]));
  if (Object.entries(change).every(([key, value]) => selection[key as keyof ToolSelection] === value)) return;
  did({ said, back: () => void store.tools.choose(before) }, () => void store.tools.choose(change));
}

/** How this device looks. */
export function chooseTheme(id: ThemeId): void {
  const before = currentTheme();
  if (before === id) return;
  const name = themes.find((one) => one.id === id)?.label ?? id;
  did({ said: `Appearance: ${name}, on this device.`, back: () => setTheme(before) }, () => setTheme(id));
}

/** Splicey, on this device only. */
export function turnHim(on: boolean): void {
  did({ said: on ? "Splicey is on, on this device." : "Splicey is off, on this device.", back: () => turnSplicey(!on) }, () => turnSplicey(on));
}
