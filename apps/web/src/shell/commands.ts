import { type ReactNode, useEffect, useLayoutEffect, useRef, useSyncExternalStore } from "react";
import type { Store } from "../store";
import { isTyping, keyOf } from "../ui/keys";
import { rememberTyping, stepTyping } from "./typing";

export type Command = {
  id: string;
  /** Says what it does, such as "Capture an idea". */
  title: string;
  /** A heading on the key sheet, such as "Playback". */
  group: string;
  /** One key or several, such as "space" or "mod+k". */
  keys?: string | readonly string[];
  /** Other words the director might type. */
  words?: string;
  icon?: ReactNode;
  /** Works while typing too. Keys with "mod" do unless this is false. */
  whileTyping?: boolean;
  /** Keeps its keys even when something else asks for them later. For a room, over the player that stays under it. */
  wins?: boolean;
  /** It costs credits, and how many is known only later. */
  spends?: boolean;
  /** On the key sheet but not in Cmd+K, such as "step one frame". */
  keyOnly?: boolean;
  /** Gets the key press when there was one, for a command with several keys. */
  run: (event?: KeyboardEvent) => void;
};

/** One thing Cmd+K found. */
export type Hit = {
  id: string;
  title: string;
  detail?: string;
  /** The SHA-256 of a small picture. */
  picture?: string;
  /** The id of the product it is for, which shows its logo. */
  product?: string;
  href: string;
  /** Higher is better. Use `score` from ./match. */
  rank: number;
};

/** Teaches Cmd+K to find a kind of thing. */
export type Finder = { id: string; label: string; find: (query: string, store: Store) => Hit[] };

let commands: readonly Command[] = [];
let finders: readonly Finder[] = [];
const listeners = new Set<() => void>();
const changed = () => {
  for (const notify of [...listeners]) notify();
};
const subscribe = (notify: () => void) => {
  listeners.add(notify);
  return () => listeners.delete(notify);
};

/** Adds commands and returns a function that removes them. A later one wins its key. */
export function registerCommands(added: readonly Command[]): () => void {
  commands = [...commands, ...added];
  changed();
  return () => {
    commands = commands.filter((each) => !added.includes(each));
    changed();
  };
}

export function registerFinder(finder: Finder): () => void {
  finders = [...finders, finder];
  changed();
  return () => {
    finders = finders.filter((each) => each !== finder);
    changed();
  };
}

/**
 * Commands that exist while a component is on screen. The list may be made again on every render.
 * It registers once and always runs the latest version. Change `key` when the set itself changes.
 */
export function useCommands(list: readonly Command[], key = ""): void {
  const latest = useRef(list);
  useLayoutEffect(() => {
    latest.current = list;
  });
  // The ids say whether the set changed. Their closures are read when they run.
  const ids = `${key}:${list.map((each) => each.id).join()}`;
  // Before the first paint. A key pressed the moment something shows has to work.
  useLayoutEffect(() => {
    if (ids === ":") return undefined;
    return registerCommands(
      latest.current.map((each) => ({ ...each, run: (event?: KeyboardEvent) => latest.current.find(({ id }) => id === each.id)?.run(event) })),
    );
  }, [ids]);
}

/** Runs a command by ID, for a button that does the same as a key. */
export function runCommand(id: string): void {
  commands.findLast((each) => each.id === id)?.run();
}

/** What can be done here and now, the latest last. */
export const commandsNow = (): readonly Command[] => commands;
export const useAllCommands = () => useSyncExternalStore(subscribe, () => commands);
export const allFinders = () => finders;

export const keysOf = (command: Command): readonly string[] =>
  command.keys === undefined ? [] : typeof command.keys === "string" ? [command.keys] : command.keys;

/** Who gets a key when several commands ask for it. */
export function holderOf(key: string, among: readonly Command[] = commands): Command | undefined {
  const asking = among.filter((each) => keysOf(each).includes(key));
  return asking.findLast(({ wins }) => wins) ?? asking.at(-1);
}

const UNDO = /^mod\+(shift\+)?z$/;
const ownField = (target: EventTarget | null): HTMLInputElement | HTMLTextAreaElement | null =>
  (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement) && target.closest("[data-own-undo]") ? target : null;

type Hold = { group: string };
/** What has the keyboard to itself, latest last. */
let holds: readonly Hold[] = [];

/**
 * While something fills the screen in front of other people, only its own group of keys works. A slip on
 * "C" must not open a sheet, and nobody on the sofa may send, undo or open anything of the director's. Typing
 * in its fields goes on as ever.
 */
export function useOnlyKeysOf(group: string, active = true): void {
  useEffect(() => {
    if (!active) return undefined;
    const hold = { group };
    holds = [...holds, hold];
    return () => {
      holds = holds.filter((each) => each !== hold);
    };
  }, [group, active]);
}

export const isKeyboardHeld = (): boolean => holds.length > 0;

/** The command that would run, and the one that may. They differ while something holds the keyboard. */
function commandFor(event: KeyboardEvent): { wanted: Command | undefined; allowed: Command | undefined } {
  const key = keyOf(event);
  const typing = isTyping(event.target);
  // Letters belong to the text while the director types.
  const able = commands.filter((each) => !typing || (each.whileTyping ?? key.startsWith("mod+")));
  return { wanted: holderOf(key, able), allowed: allowedFor(key, able) };
}

function allowedFor(key: string, among: readonly Command[] = commands): Command | undefined {
  const hold = holds.at(-1);
  return holderOf(key, hold ? among.filter(({ group }) => group === hold.group) : among);
}

/** A sheet is open, and nothing behind it answers. */
function isCovered(): boolean {
  const modal = document.querySelector("dialog[open]");
  return modal !== null && !modal.hasAttribute("data-allow-keys");
}

/** Takes back what he typed in this field. When nothing here is left, it is the studio's turn. */
function undoIn(field: HTMLInputElement | HTMLTextAreaElement, direction: "back" | "again"): void {
  if (stepTyping(field, direction) || isCovered()) return;
  allowedFor(direction === "back" ? "mod+z" : "mod+shift+z")?.run();
}

/**
 * Undo and Redo in the Edit menu, or a shake of the phone, send no key press. The browser says what it is
 * about to do, and it may be in another field than the one he is in.
 */
function onHistory(event: Event): void {
  if (!(event instanceof InputEvent) || !event.inputType.startsWith("history")) return;
  const here = ownField(document.activeElement);
  if (!here && !ownField(event.target)) return;
  event.preventDefault();
  if (here) undoIn(here, event.inputType === "historyRedo" ? "again" : "back");
}

/** Call once. */
export function listenForKeys(): () => void {
  const onKey = (event: KeyboardEvent) => {
    if (event.defaultPrevented || event.isComposing) return;
    const field = UNDO.test(keyOf(event)) && ownField(event.target);
    if (field) {
      event.preventDefault();
      undoIn(field, event.shiftKey ? "again" : "back");
      return;
    }
    if (isCovered()) return;
    const { wanted, allowed: command } = commandFor(event);
    if (!command) {
      // Held back, and not left for the browser to make something else of.
      if (wanted) event.preventDefault();
      return;
    }
    const target = event.target instanceof Element ? event.target : null;
    // Return presses a focused control. Space does too when he walked to it with the keyboard. A
    // button he only clicked keeps the focus, and there Space still plays the film.
    const control = target?.closest("button, a, summary, input");
    if (control && keyOf(event) === "enter") return;
    // The arrow keys move a focused slider, not the film.
    if (control?.matches("[type=range]") && /arrow|^home$|^end$/.test(keyOf(event))) return;
    if (control && keyOf(event) === "space" && !control.matches("a, [type=radio]") && control.matches(":focus-visible")) return;
    if (control instanceof HTMLElement && keyOf(event) === "space") control.blur();
    if (target?.closest("[popover]:not(.splicey-mark)") && !keyOf(event).includes("mod+")) return;
    event.preventDefault();
    command.run(event);
  };
  window.addEventListener("keydown", onKey);
  document.addEventListener("beforeinput", onHistory, true);
  const forget = rememberTyping();
  return () => {
    window.removeEventListener("keydown", onKey);
    document.removeEventListener("beforeinput", onHistory, true);
    forget();
  };
}
