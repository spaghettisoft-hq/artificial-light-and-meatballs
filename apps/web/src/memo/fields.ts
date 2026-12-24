import { listening, moveTalking, pressAgain, stayOn, stopTalking } from ".";
import { isTyping } from "../ui/keys";
import { listenForTalkKey } from "./key";

/** A field on screen that he can talk to. */
export type OpenField = {
  box: string;
  isMain: boolean;
  /** Comes when no other field wants the key. One at most. */
  isLast?: boolean;
  /** Fields with the same one hand the microphone on to each other. */
  group: string | undefined;
  element: () => HTMLElement | null;
  /** Gets ready for his words, and listens unless it does already. */
  start: () => void;
  /** Gets ready for words of a microphone that is on already. */
  ready: () => void;
  /** In place of what the key does with a field: see `KeyWork`. */
  key?: { near: (isNear: boolean) => void; held: (isHeld: boolean, isCut: boolean) => void; again: () => void; leave: () => void };
};

/** The next card is there well before this. */
const NEXT_MS = 300;
let fields: readonly OpenField[] = [];
let stopAll: (() => void) | undefined;
/** The field with the microphone has gone, and the next one may be on its way. */
let leaving: { group: string; timer: ReturnType<typeof setTimeout> } | undefined;

/** The field with the caret, or the main one when no other has it. */
function chosen(): OpenField | undefined {
  const active = document.activeElement;
  const inside = fields.findLast((each) => active !== null && each.element() === active);
  return inside ?? fields.findLast(({ isMain }) => isMain) ?? fields.findLast(({ isLast }) => isLast);
}

const holder = (): OpenField | undefined => fields.findLast(({ box }) => box === listening()?.box);

/** Nobody waits for the next field any more. Call it when he turns the microphone on himself, or that would end soon. */
export function stopWaiting(): void {
  clearTimeout(leaving?.timer);
  leaving = undefined;
}

function take(field: OpenField): void {
  stopWaiting();
  if (listening()?.box === field.box) return;
  field.ready();
  moveTalking(field.box);
}

/** The caret is in this field now. A microphone that stays on goes along in its group, and is no longer meant for one outside of it. */
export function comeInto(field: OpenField): void {
  const now = listening();
  if (!now?.staysOn || now.box === field.box) return;
  const group = leaving?.group ?? holder()?.group;
  if (group !== undefined && group === field.group) take(field);
  else stopTalking(now.box);
}

/** The key, and the caret in a text nobody can talk to. A main field hears him wherever it is, and any other one only while it is there. */
function listenAll(): () => void {
  /** The field this press of the key is for, also when it has no microphone. */
  let held: OpenField | undefined;
  const stop = () => {
    const { box } = listening() ?? {};
    if (box !== undefined) stopTalking(box);
  };
  const stopKeys = listenForTalkKey({
    isOn: () => listening() !== undefined,
    start: () => {
      held = chosen();
      held?.start();
    },
    stay: stayOn,
    again: () => {
      const own = holder()?.key;
      // While ALM talks, the key cuts in, for him as for any field.
      if (own && !listening()?.isOver) own.again();
      else pressAgain();
    },
    stop,
    leave: () => {
      const own = holder()?.key;
      if (own) own.leave();
      else stop();
    },
    near: (isNear) => {
      // In a text he is about to type a letter, and somebody who pops up for each of them is a pest.
      if (isNear && isTyping(document.activeElement)) return;
      if (isNear) held = chosen();
      held?.key?.near(isNear);
    },
    held: (isHeld, isCut) => {
      if (isHeld) held = holder() ?? held;
      held?.key?.held(isHeld, isCut);
      return held?.key !== undefined;
    },
  });
  const onFocus = ({ target }: FocusEvent) => {
    const now = listening();
    if (!now?.staysOn || leaving || holder()?.isMain || !isTyping(target) || fields.some(({ element }) => element() === target)) return;
    stopTalking(now.box);
  };
  document.addEventListener("focusin", onFocus);
  return () => {
    stopKeys();
    document.removeEventListener("focusin", onFocus);
  };
}

export function openField(field: OpenField): () => void {
  const now = listening();
  const group = leaving?.group ?? holder()?.group;
  fields = [...fields, field];
  stopAll ??= listenAll();
  const isNext = field.isMain && field.group !== undefined && field.group === group && now?.staysOn;
  if (isNext || now?.box === field.box) take(field);
  // It may have had the caret from the start.
  else if (field.element() !== null && field.element() === document.activeElement) comeInto(field);
  return () => {
    fields = fields.filter((each) => each !== field);
    const now = listening();
    // Nothing listens for a field that isn't there. The same one can be on screen twice.
    if (now?.box === field.box && !fields.some(({ box }) => box === field.box)) {
      if (now.staysOn && field.group !== undefined) {
        stopWaiting();
        leaving = { group: field.group, timer: setTimeout(() => {
          leaving = undefined;
          stopTalking(field.box);
        }, NEXT_MS) };
      } else stopTalking(field.box);
    }
    if (fields.length > 0) return;
    stopAll?.();
    stopAll = undefined;
  };
}
