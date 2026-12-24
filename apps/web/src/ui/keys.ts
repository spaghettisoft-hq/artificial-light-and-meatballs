/** Keys are written "mod+shift+k". "mod" is Command on a Mac and Control elsewhere. */

export const isMac = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.userAgent);

const SYMBOLS: Record<string, string> = {
  mod: isMac ? "⌘" : "Ctrl",
  shift: isMac ? "⇧" : "Shift",
  alt: isMac ? "⌥" : "Alt",
  "alt-right": isMac ? "Right ⌥" : "Right Alt",
  "meta-right": isMac ? "Right ⌘" : "Right Windows key",
  ctrl: isMac ? "⌃" : "Ctrl",
  enter: "Return",
  escape: "Esc",
  space: "Space",
  arrowup: "↑",
  arrowdown: "↓",
  arrowleft: "←",
  arrowright: "→",
  tab: "Tab",
  backspace: isMac ? "⌫" : "Backspace",
  delete: isMac ? "⌦" : "Delete",
};

export function keyLabels(keys: string): string[] {
  return keys.split("+").map((key) => SYMBOLS[key.toLowerCase()] ?? key.toUpperCase());
}

/** Turns an event into the same spelling, so a lookup is one map read. */
export function keyOf(event: KeyboardEvent): string {
  const parts: string[] = [];
  if (isMac ? event.metaKey : event.ctrlKey) parts.push("mod");
  if (isMac && event.ctrlKey) parts.push("ctrl");
  if (event.altKey) parts.push("alt");
  const key = event.key === " " ? "space" : event.key.toLowerCase();
  // "?" already implies Shift. Only named keys and letters spell it out.
  if (event.shiftKey && (key.length > 1 || /[a-z]/.test(key))) parts.push("shift");
  parts.push(key);
  return parts.join("+");
}

/** True while a person is typing, when single-letter keys belong to the text. */
export function isTyping(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable || target instanceof HTMLTextAreaElement) return true;
  return target instanceof HTMLInputElement && !["range", "radio", "checkbox", "button"].includes(target.type);
}
