import { useSyncExternalStore } from "react";
import type { Store } from "../store";
import { forgetLanded, land } from "./landing";
import { Memos, SILENT, type Talking } from "./memos";
import { hushAll } from "../media/own-sound";
import { openEar } from "./ear";

export type { Talking } from "./memos";
export { TalkButton, TalkNote, talkingPrompt } from "./Talk";
export { type Talk, type TalkField, useTalk } from "./use-talk";
export { setTalkKey, TALK_KEYS, type TalkKey, useTalkKeyName } from "./key";
export type { Words } from "./landing";
export { clock } from "./spoken";
export { askForMicrophone, MicrophoneError, type NoMicrophone } from "./microphone";
export { SILENT } from "./memos";

let open: Memos | undefined;
/** Until it is known whether words from before are still on their way. */
let isOpening = false;
/** The field he pressed for before the recorder was there, which takes a moment at the start. */
let wanted: { box: string; staysOn: boolean } | undefined;
const listeners = new Set<() => void>();
const tell = () => {
  for (const listener of [...listeners]) listener();
};
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

/** Call once. It also goes on with whatever he was saying when the app last closed. */
export async function openMemos(store: Store, database: string, microphone = openEar): Promise<() => void> {
  isOpening = true;
  tell();
  const memos = await Memos.open(database, { store, onHeard: land, onRemoved: forgetLanded, microphone });
  open = memos;
  isOpening = false;
  const stop = memos.subscribe(tell);
  // He went to another page, locked the screen or put the phone in a pocket. Nothing listens where he can't see it.
  const onHidden = () => document.hidden && memos.stop();
  document.addEventListener("visibilitychange", onHidden);
  tell();
  if (wanted) {
    const { box, staysOn } = wanted;
    startTalking(box);
    if (staysOn) stayOn();
  }
  return () => {
    document.removeEventListener("visibilitychange", onHidden);
    stop();
    memos.close();
    if (open === memos) open = undefined;
    tell();
  };
}

/** Call it from a press or a key. ALM is silent when he wants to be heard. */
export function startTalking(box: string): void {
  hushAll();
  wanted = open ? undefined : { box, staysOn: false };
  void open?.listen(box);
}

/** It goes on without his finger on anything. */
export function stayOn(): void {
  if (wanted) wanted.staysOn = true;
  open?.stay();
}

/** The microphone stays as it is, and what he says from now on is for this field. */
export const moveTalking = (box: string): void => open?.move(box);

/** The field that is being listened for, and whether that goes on by itself. */
export const listening = (): { box: string; staysOn: boolean; isOver?: boolean } | undefined => open?.listening ?? wanted;

/** One more press while it is on. If ALM talks he wants to cut in, and otherwise he is done. */
export function pressAgain(): void {
  const now = listening();
  if (now?.isOver) hushAll();
  else if (now) stopTalking(now.box);
}

/** Stops listening for this field, and leaves another one alone. */
export function stopTalking(box: string): void {
  if (wanted?.box === box) wanted = undefined;
  if (open?.box === box) open.stop();
}

/** He would rather go on without the words that don't come. */
export const leaveWordsOut = (box: string): void => open?.leaveOut(box);

/** What he said here is sent. What went wrong with it is no news any more. */
export const settleWords = (box: string): void => open?.settle(box);

const OPENING: Talking = { ...SILENT, isReady: false };

const talkingNow = (box: string): Talking => open?.talking(box) ?? (isOpening ? OPENING : SILENT);
/** What he is saying to one field. */
export const useTalking = (box: string): Talking => useSyncExternalStore(subscribe, () => talkingNow(box));
/** The same for something that goes on without a page. `listener` runs many times a second while he talks. */
export const onTalking = subscribe;
export { landings, openBox } from "./landing";
export { type OpenField, openField, stopWaiting } from "./fields";
export { talkingNow };

/** Whether every word he said is in the field, so that it can be sent. The last ones may say whose it is. */
export const isAllSaid = ({ isReady, phase, waiting }: Talking): boolean => isReady && phase === "off" && waiting === 0;

/** False where nothing can listen, such as a page that isn't on https. The types say there is always a device. */
export const canTalk = (): boolean => Boolean(navigator.mediaDevices);
