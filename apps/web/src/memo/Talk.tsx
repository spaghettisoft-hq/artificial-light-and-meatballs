import "./talk.css";
import { type PointerEvent, type RefObject, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useTalkKeyName } from "./key";
import type { Talking } from "./memos";
import { isTouch } from "../shell/touch";
import { hushAll } from "../media/own-sound";
import { Button, IconButton } from "../ui";
import { BareButton } from "../ui/Button";
import { Mic, Square } from "../ui/icons";
import { isMac, keyLabels } from "../ui/keys";

/** By then most people have said something. */
const SILENCE_MS = 4000;
/** Longer than a press takes, so he is holding it. */
const HELD_MS = 350;

type TalkButtonProps = {
  talking: Talking;
  /** He pressed Return, and it goes as soon as the last words are here. */
  isSending?: boolean;
  onTalk: () => void;
  /** He let go right away, so it goes on until he presses again. */
  onStay: () => void;
  onHush: () => void;
};

/**
 * The microphone, for any field. A press turns it on or off, and while he holds it he talks. A ring grows as
 * loud as he is, and never goes while it stays on. `--talk-size` makes it smaller.
 */
export function TalkButton({ talking, isSending = false, onTalk, onStay, onHush }: TalkButtonProps) {
  const { phase, level, waiting, staysOn, isOver } = talking;
  const isOn = phase !== "off";
  const key = useTalkKeyName();
  const button = useRef<HTMLButtonElement>(null);
  const isAway = useAway(button, staysOn);
  /** When he began to press, if that turned it on. */
  const since = useRef<number>(undefined);
  /** The click that follows a press belongs to it. One from a keyboard or a screen reader comes alone. */
  const isPress = useRef(false);
  const press = (event: PointerEvent<HTMLButtonElement>) => {
    // The caret stays in the words.
    event.preventDefault();
    if (event.button !== 0) return;
    isPress.current = !isOn;
    if (isOn) return;
    since.current = event.timeStamp;
    onTalk();
    // Opening a microphone can keep the page busy, and that is no part of how long he held it.
    setTimeout(() => {
      if (since.current !== undefined) since.current = performance.now();
    });
    try {
      // He may slide off it while he talks.
      event.currentTarget.setPointerCapture(event.pointerId);
    } catch {
      // He has let go already.
    }
  };
  /** `at` is when he did, and not when the page got to it. */
  const letGo = (at: number, isCut: boolean) => {
    if (since.current === undefined) return;
    const isHeld = at - since.current > HELD_MS;
    since.current = undefined;
    if (isHeld || isCut) onHush();
    else onStay();
  };
  const click = () => {
    const isPart = isPress.current;
    isPress.current = false;
    if (isPart) return;
    if (isOn) return isOver ? hushAll() : onHush();
    onTalk();
    onStay();
  };
  return (
    <>
    <IconButton
      ref={button}
      className="talk-button"
      label={isOver ? "Cut in" : isOn ? "Stop listening" : "Talk"}
      // When he is silent there is no ring. This still says that it listens, and what a press does.
      icon={phase === "listening" && !isOver ? <Square /> : <Mic />}
      keys={key}
      // He knows what he pressed, and a hint would lie over what comes next.
      {...(isOn && { "data-tip": undefined })}
      pressed={isOn}
      data-phase={phase}
      data-over={isOver ? "" : undefined}
      data-stays={staysOn ? "" : undefined}
      data-writing={!isOn && (waiting > 0 || isSending) ? "" : undefined}
      style={{ "--level": level.toFixed(2) }}
      onPointerDown={press}
      onPointerUp={(event) => letGo(event.timeStamp, false)}
      onPointerCancel={(event) => letGo(event.timeStamp, true)}
      onClick={click}
      // A long press on a phone would ask what to do with it.
      onContextMenu={(event) => event.preventDefault()}
    />
    {isAway && createPortal(
      <BareButton type="button" className="talk-away" aria-label="Stop listening" onPointerDown={(event) => event.preventDefault()} onClick={onHush} style={{ "--level": level.toFixed(2) }}>
        <Square />
        The microphone is on
      </BareButton>,
      document.body,
    )}
    </>
  );
}

/** Whether something that is on has been scrolled out of sight. Then it has to show somewhere else. */
function useAway(element: RefObject<HTMLElement | null>, isOn: boolean): boolean {
  const [isAway, setAway] = useState(false);
  useEffect(() => {
    if (!isOn || !element.current || typeof IntersectionObserver === "undefined") return setAway(false);
    const observer = new IntersectionObserver(([entry]) => setAway(entry !== undefined && !entry.isIntersecting));
    observer.observe(element.current);
    return () => observer.disconnect();
  }, [element, isOn]);
  return isAway;
}

/** What an empty field says while he talks to it. */
export function talkingPrompt({ phase, waiting, isOver }: Talking): string | undefined {
  if (phase === "listening" && !isOver) return "I’m listening.";
  return phase === "off" && waiting > 0 ? "Writing it down…" : undefined;
}

/** Nobody asks him a second time, so he has to know where to look. */
function whereToAllow(): string {
  const onMac = "System Settings, Privacy & Security, Microphone";
  if (/\bALMShell\//.test(navigator.userAgent)) return `macOS keeps ALM from the microphone. Turn it on in ${onMac}, then press again.`;
  const inBrowser = "The browser keeps ALM from the microphone. Allow it for this page in the browser’s settings, then press again.";
  return isMac && !isTouch() ? `${inBrowser} If it is on there, look in ${onMac}.` : inBrowser;
}

/** The end of a draft this long is what he said just now. */
const DRAFT_LENGTH = 160;
const endOf = (draft: string): string => (draft.length > DRAFT_LENGTH ? `…${draft.slice(-DRAFT_LENGTH).replace(/^\S*/u, "")}` : draft);

const WHY: Record<Exclude<NonNullable<Talking["why"]>, "refused">, string> = {
  missing: "There is no microphone here.",
  busy: "Another app is using the microphone.",
  unsupported: "The microphone doesn’t work here yet.",
  lost: "The microphone went away. Everything up to there is kept.",
  quiet: "I heard nothing for three minutes, so I stopped listening.",
  long: "That is almost an hour, as long as one idea can be. Everything you said is kept.",
};

/** What was heard so far, and one line when something isn't as he would expect. `sends` when turning it off sends what he said. */
export function TalkNote({ talking, onLeaveOut, sends = false }: { talking: Talking; onLeaveOut: () => void; sends?: boolean }) {
  const { why, isStuck, isMissing, staysOn, isOver, draft } = talking;
  const isSilent = useSilence(talking);
  const [key] = keyLabels(useTalkKeyName());
  const note = why
    ? why === "refused" ? whereToAllow() : WHY[why]
    : isStuck
      ? "The words are taking a while. What you said is safe on this device."
      : isMissing
        ? "Part of what you said couldn’t be written down. Say it again, or type it."
        : isOver
          ? isTouch() ? "ALM is talking. Press the microphone to cut in." : `ALM is talking. Press ${key} to cut in.`
        : isSilent
          ? "I can’t hear you yet."
          : staysOn && `It stays on. Press ${isTouch() ? "the microphone" : key} to ${sends ? "send" : "turn it off"}.`;
  return (
    <p className="talk-note" role="status">
      {draft && <span className="talk-draft">{endOf(draft)}</span>}
      {note}
      {note && isStuck && !why && (
        <Button look="quiet" onClick={onLeaveOut}>
          Go on without them
        </Button>
      )}
    </p>
  );
}

/** True when it has listened for a while and heard nothing, as when the microphone is off or covered. */
function useSilence({ phase, hasSpoken, isOver }: Talking): boolean {
  const [isSilent, setSilent] = useState(false);
  const isWaiting = phase === "listening" && !hasSpoken && !isOver;
  useEffect(() => {
    if (!isWaiting) return setSilent(false);
    const timer = setTimeout(() => setSilent(true), SILENCE_MS);
    return () => clearTimeout(timer);
  }, [isWaiting]);
  return isSilent;
}
