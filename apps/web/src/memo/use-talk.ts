import { type RefObject, useEffect, useLayoutEffect, useRef } from "react";
import { isTouch } from "../shell/touch";
import { listening, startTalking, stayOn, stopTalking, type Talking, useTalking } from ".";
import { comeInto, openField, type OpenField, stopWaiting } from "./fields";
import { openBox, type Words } from "./landing";
import { joinWords, movedPlace } from "./spoken";

type AnyField = {
  /** Which field this is, for good, such as "idea" or "note:" and the scene's id. Words find their way back to it by this name. */
  box: string;
  /** Holding the key talks to this field wherever the caret is. Others only answer while the caret is in them. One on a screen. */
  isMain?: boolean;
  /**
   * A microphone that is on to stay goes along to the next field with the same name, when he puts the caret
   * there, or when that is the main one and comes up in place of this. Without it, it ends with this field.
   */
  group?: string;
};
type TextField = AnyField & {
  field: RefObject<HTMLTextAreaElement | null>;
  /**
   * Saves the text, and says whether it did before it returns. On `true` the words are deleted everywhere
   * else. On `false` what he said stays, and comes back at the next start. Save with `keepLocal`, so that
   * the words and the note that they have landed survive a crash together.
   */
  save: (text: string) => boolean;
  /** It can be a page long, so a long pause after a sentence begins a new paragraph. */
  hasParagraphs?: boolean;
};
/** For what isn't one text, such as numbered sentences. */
type PhraseField = AnyField & {
  /** Each phrase with its times, in the order he said them. Saves it and answers as `save` does. The same `id` can come again. */
  onHeard: (words: Words) => boolean;
};
export type TalkField = TextField | PhraseField;

export type Talk = {
  talking: Talking;
  start: () => void;
  /** It goes on until he ends it. */
  stay: () => void;
  stop: () => void;
  /** Call it with every edit, so the next words still go where they belong. */
  follow: (before: string, after: string) => void;
  /** The field is empty again. */
  forget: () => void;
};

/**
 * Lets him talk to a text field. What he says goes where he would have typed it. The field needs an
 * `onInput` that takes the text, as `InlineText` has. Show it with `TalkButton` and `TalkNote`, and don't
 * send anything before `isAllSaid(talking)`.
 */
export function useTalk(talkField: TalkField): Talk {
  const { box, isMain = false, group } = talkField;
  const field = "field" in talkField ? talkField.field : NO_FIELD;
  const talking = useTalking(box);
  /** Where the next words go. The end, unless he put the caret somewhere before he spoke. */
  const place = useRef<number | undefined>(undefined);
  /** When the last phrase ended, for as long as the next one goes right behind it. */
  const lastTo = useRef<number | undefined>(undefined);

  const put = (words: Words): boolean => {
    if ("onHeard" in talkField) return talkField.onHeard(words);
    const element = field.current;
    if (!element) return false;
    const at = place.current ?? element.value.length;
    const { selectionStart, selectionEnd } = element;
    const { end, added } = joinWords(element.value.slice(0, at), words.text, element.value.slice(at), talkField.hasParagraphs === true && lastTo.current !== undefined && words.from - lastTo.current >= PARAGRAPH_MS);
    lastTo.current = words.to || undefined;
    // An edit like one of his, so Cmd+Z takes back a phrase. Said first, because undo looks at what was there before.
    const edit = { inputType: "insertFromDictation", data: added, bubbles: true };
    element.dispatchEvent(new InputEvent("beforeinput", edit));
    element.setRangeText(added, at, at, "preserve");
    // His caret stays where he has it, or goes along at the end of the words.
    if (selectionStart === at && selectionEnd === at) element.setSelectionRange(end, end);
    element.dispatchEvent(new InputEvent("input", edit));
    place.current = end;
    // He watches his words come, unless he is busy with ones further up.
    if (!element.value.slice(end) && (document.activeElement !== element || element.selectionStart === end)) showEnd(element);
    return talkField.save(element.value);
  };
  const latestPut = useRef(put);
  useLayoutEffect(() => {
    latestPut.current = put;
  });
  useEffect(() => openBox(box, (words) => latestPut.current(words)), [box]);
  // A field that opens with words in it and the focus has its caret in front of them. He goes on at the end.
  useLayoutEffect(() => {
    const element = field.current;
    if (element && document.activeElement === element && element.selectionEnd === 0) element.setSelectionRange(element.value.length, element.value.length);
  }, [field]);

  const ready = () => {
    const element = field.current;
    const isInside = element !== null && document.activeElement === element && element.selectionEnd < element.value.length;
    const next = isInside ? element.selectionEnd : undefined;
    if (next !== place.current) lastTo.current = undefined;
    place.current = next;
  };
  const start = () => {
    // Asked and not taken from the last render, because two taps can come before the next one.
    if (listening()?.box === box) return;
    stopWaiting();
    const element = field.current;
    ready();
    // So that Return sends it. On a phone this would bring up the keyboard, over what he is about to read.
    if (!isTouch()) element?.focus();
    startTalking(box);
  };
  const stop = () => stopTalking(box);
  const latest = useRef({ start, ready });
  useLayoutEffect(() => {
    latest.current = { start, ready };
  });
  // It can become the main one while he talks to it, and goes on listening.
  const main = useRef(isMain);
  const own = useRef<OpenField>(undefined);
  useLayoutEffect(() => {
    main.current = isMain;
    if (own.current) own.current.isMain = isMain;
  }, [isMain]);
  // Before the first paint. A key pressed the moment something shows has to work.
  useLayoutEffect(() => {
    const open: OpenField = { box, isMain: main.current, group, element: () => field.current, start: () => latest.current.start(), ready: () => latest.current.ready() };
    own.current = open;
    const element = field.current;
    const onFocus = () => comeInto(open);
    element?.addEventListener("focus", onFocus);
    const close = openField(open);
    return () => {
      element?.removeEventListener("focus", onFocus);
      close();
    };
  }, [box, group, field]);

  return {
    talking,
    start,
    stay: stayOn,
    stop,
    follow: (before, after) => {
      if (place.current !== undefined) place.current = movedPlace(place.current, before, after);
    },
    forget: () => {
      place.current = undefined;
      lastTo.current = undefined;
    },
  };
}

/**
 * Between the end of one phrase and the start of the next, which both keep some of the quiet around them. He
 * was silent for two seconds more than this, which is longer than somebody looks for a word.
 */
const PARAGRAPH_MS = 1_400;

const NO_FIELD: RefObject<HTMLTextAreaElement | null> = { current: null };

/**
 * Scrolls when the last line is under the edge, of the window or of whatever scrolls the words in it.
 * `scroll-margin-bottom` says what lies over the page there, and `scroll-padding-bottom` what does in a part of it.
 */
function showEnd(element: HTMLElement): void {
  const covered = Number.parseFloat(getComputedStyle(element).scrollMarginBottom) || 0;
  let edge = window.innerHeight;
  for (let around = element.parentElement; around; around = around.parentElement) {
    const { overflowY, scrollPaddingBottom } = getComputedStyle(around);
    if (overflowY !== "auto" && overflowY !== "scroll") continue;
    edge = Math.min(edge, around.getBoundingClientRect().bottom - (Number.parseFloat(scrollPaddingBottom) || 0));
    break;
  }
  if (element.getBoundingClientRect().bottom + covered > edge) element.scrollIntoView({ block: "end" });
}
