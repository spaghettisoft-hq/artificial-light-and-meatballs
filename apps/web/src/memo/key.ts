import { useSyncExternalStore } from "react";
import { isMac } from "../ui/keys";

/** Keys that type nothing by themselves, so they can be held and tapped in the middle of a sentence. */
export const TALK_KEYS = [
  { value: "alt", label: isMac ? "⌥ Option" : "Alt" },
  { value: "alt-right", label: isMac ? "Right ⌥ Option" : "Right Alt" },
  { value: "meta-right", label: isMac ? "Right ⌘ Command" : "Right Windows key" },
  { value: "ctrl", label: isMac ? "⌃ Control" : "Ctrl" },
] as const;
export type TalkKey = (typeof TALK_KEYS)[number]["value"];

let key: TalkKey = "alt";
const listeners = new Set<() => void>();

/** Counts from the next press on. What nobody knows is ⌥. */
export function setTalkKey(value: string | undefined): void {
  const next = TALK_KEYS.find((each) => each.value === value)?.value ?? "alt";
  if (next === key) return;
  key = next;
  for (const listener of [...listeners]) listener();
}
export const useTalkKeyName = (): TalkKey => useSyncExternalStore(
  (listener) => {
    listeners.add(listener);
    return () => listeners.delete(listener);
  },
  () => key,
);

const OWN: Record<TalkKey, { is: (event: KeyboardEvent) => boolean; flag: "altKey" | "metaKey" | "ctrlKey" }> = {
  alt: { is: (event) => event.key === "Alt", flag: "altKey" },
  "alt-right": { is: (event) => event.key === "Alt" && event.code === "AltRight", flag: "altKey" },
  "meta-right": { is: (event) => event.key === "Meta" && event.code === "MetaRight", flag: "metaKey" },
  ctrl: { is: (event) => event.key === "Control", flag: "ctrlKey" },
};
const FLAGS = ["altKey", "metaKey", "ctrlKey", "shiftKey"] as const;

/** By now it is hardly the start of a letter with ⌥. Whoever comes may show himself, and nothing listens yet. */
const NEAR_MS = 60;
/** Long enough that ⌥ with a letter is still just a letter. */
const HOLD_MS = 180;
/** From the end of one tap to the end of the next. */
const DOUBLE_MS = 400;

export type KeyWork = {
  /** Whether it listens now, however that began. */
  isOn: () => boolean;
  start: () => void;
  /** Goes on without the key. */
  stay: () => void;
  /** One tap while it is on. */
  again: () => void;
  stop: () => void;
  /** Escape while it is on. */
  leave: () => void;
  /** The key is down, and may be meant for talking. False when it wasn't. */
  near: (isNear: boolean) => void;
  /**
   * He holds it, also while it is on to stay. True when somebody makes use of that, and then letting go ends
   * nothing that stays. `isCut` when something else ended it, such as another key or another window.
   */
  held: (isHeld: boolean, isCut: boolean) => boolean;
};

/**
 * Held, he talks until he lets go. Tapped twice, it stays on, and one more tap or Escape ends it. With
 * another key or a click it means something else, and nothing happens.
 */
export function listenForTalkKey({ isOn, start, stay, again, stop, leave, near, held }: KeyWork): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let coming: ReturnType<typeof setTimeout> | undefined;
  /** What letting go of the key will mean. `more` is for one held while it is on to stay. */
  let press: "tap" | "hold" | "end" | "more" | undefined;
  let pressedAt = 0;
  let tappedAt = Number.NEGATIVE_INFINITY;

  const letGo = (isCut = false) => {
    clearTimeout(timer);
    clearTimeout(coming);
    const was = press;
    press = undefined;
    if (was === "tap") near(false);
    if (was === "hold" || was === "more") held(false, isCut);
    if (was === "hold") stop();
    return was;
  };
  const isSomethingElse = () => {
    letGo(true);
    tappedAt = Number.NEGATIVE_INFINITY;
  };
  const down = (event: KeyboardEvent) => {
    if (event.key === "Escape" && !event.isComposing && isOn()) {
      // While it is still known who listens.
      leave();
      isSomethingElse();
      // It ends the listening, and not the sheet or the page he is on.
      event.preventDefault();
      event.stopImmediatePropagation();
      return;
    }
    const { is, flag } = OWN[key];
    if (!is(event) || FLAGS.some((each) => each !== flag && event[each])) return isSomethingElse();
    if (event.repeat || press) return;
    press = isOn() ? "end" : "tap";
    pressedAt = event.timeStamp;
    if (press === "tap") {
      coming = setTimeout(() => near(true), NEAR_MS);
      timer = setTimeout(() => {
        press = "hold";
        start();
        held(true, false);
      }, HOLD_MS);
    } else timer = setTimeout(() => {
      if (held(true, false)) press = "more";
    }, HOLD_MS);
  };
  const up = (event: KeyboardEvent) => {
    if (!OWN[key].is(event)) return;
    const was = letGo();
    // When he did it, and not when the page got to it. On a busy Mac a short tap can look like a long one.
    const now = event.timeStamp;
    if (was === "end") again();
    if (was !== "tap" && !(was === "hold" && now - pressedAt < HOLD_MS)) return;
    if (now - tappedAt > DOUBLE_MS) return void (tappedAt = now);
    tappedAt = Number.NEGATIVE_INFINITY;
    start();
    stay();
  };
  window.addEventListener("keydown", down, { capture: true });
  window.addEventListener("keyup", up, { capture: true });
  // He draws on a picture while he holds it and talks. Only a press that is not talking yet was for the click.
  const point = () => press === "hold" || press === "more" || isSomethingElse();
  window.addEventListener("pointerdown", point, { capture: true });
  // He let go in another window, and nobody says so here.
  window.addEventListener("blur", isSomethingElse);
  return () => {
    isSomethingElse();
    window.removeEventListener("keydown", down, { capture: true });
    window.removeEventListener("keyup", up, { capture: true });
    window.removeEventListener("pointerdown", point, { capture: true });
    window.removeEventListener("blur", isSomethingElse);
  };
}
