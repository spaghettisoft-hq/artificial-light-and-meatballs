import { useSyncExternalStore } from "react";

export const themes = [
  { id: "studio-dark", label: "Scout" },
  { id: "studio-parchment", label: "Parchment" },
  { id: "obsidian-silver", label: "Obsidian" },
] as const;

export type ThemeId = (typeof themes)[number]["id"];

/** index.html reads the same key before first paint, so a theme never flashes. */
const KEY = "alm.theme";
const listeners = new Set<() => void>();

function isThemeId(value: string | null | undefined): value is ThemeId {
  return themes.some((theme) => theme.id === value);
}

export function currentTheme(): ThemeId {
  const value = document.documentElement.dataset.theme;
  return isThemeId(value) ? value : "studio-dark";
}

export function setTheme(id: ThemeId): void {
  document.documentElement.dataset.theme = id;
  try {
    localStorage.setItem(KEY, id);
  } catch {
    // Private windows can refuse storage. The theme still applies for this visit.
  }
  for (const notify of listeners) notify();
}

export function useTheme(): ThemeId {
  return useSyncExternalStore((notify) => {
    listeners.add(notify);
    return () => listeners.delete(notify);
  }, currentTheme);
}
