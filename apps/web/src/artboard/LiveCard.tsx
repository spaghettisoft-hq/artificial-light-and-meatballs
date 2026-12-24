import "./artboard.css";
import { type PointerEvent as ReactPointerEvent, useEffect, useLayoutEffect, useRef, useState } from "react";
import { type Card, type CardFiles, fitCard, renderCard } from "../player";

export type Spot = { x: number; y: number };

type LiveCardProps = {
  card: Card;
  files?: CardFiles;
  /** What each empty line says until he writes on it. A line that is not here can't be typed on. */
  hints?: Readonly<Record<string, string>>;
  /** `base` is what the line said before this letter, as he saw it. */
  onWords?: (slot: string, words: string, base: string) => void;
  /** Changes when he asked for other words himself, such as with undo. Only then may the line he is in change under him. */
  asked?: string;
  /** He is done with the words for now. */
  onLeave?: () => void;
  onTyping?: () => void;
  /** Where he put the words, in hundredths. Runs once, when he lets go. */
  onPlace?: (slot: string, spot: Spot) => void;
};

/** Holds a place for words that are not there yet, because a card leaves out what is blank. */
const BLANK = "​";
const DRAG_FROM = 4;
/** Close enough to the middle to mean the middle. */
const PULL = 2.5;

/** What he typed and not how it looks: `innerText` would hand back the capitals that the type is set in. */
const read = (node: HTMLElement): string => {
  const parts = [...node.childNodes].map((child) => (child.nodeName === "BR" ? "\n" : (child.textContent ?? "")));
  return parts.join("").replaceAll(BLANK, "").replace(/\n$/, "");
};
const slotIn = (target: EventTarget | null): HTMLElement | null => (target instanceof Element ? target.closest<HTMLElement>("[data-slot]") : null);

/**
 * The player's own drawing of a card, with letters he can type on and move. What is under the caret is
 * what ends up in the file.
 */
export function LiveCard({ card, files = {}, hints, asked = "", onWords, onLeave, onTyping, onPlace }: LiveCardProps) {
  const host = useRef<HTMLDivElement>(null);
  /** What the drawing says. It can be older than the card while he is in a line. */
  const drawn = useRef<{ template: string; look: string; text: Card["text"] }>(undefined);
  const heard = useRef(asked);
  const isDrawing = useRef(false);
  const [, setVisits] = useState(0);
  const isWords = (slot: string) => hints?.[slot] !== undefined;
  const look = JSON.stringify([{ ...card, text: Object.entries(card.text).filter(([slot]) => !isWords(slot)) }, files, Object.keys(hints ?? {})]);

  const draw = (element: HTMLElement) => {
    const focused = lineInHand(element)?.dataset.slot;
    const text = { ...card.text };
    for (const slot of Object.keys(hints ?? {})) if (!text[slot]?.trim()) text[slot] = BLANK;
    const made = renderCard({ ...card, text }, files);
    for (const words of made.querySelectorAll<HTMLElement>("[data-slot]")) {
      const hint = hints?.[words.dataset.slot ?? ""];
      if (hint === undefined) continue;
      words.contentEditable = "plaintext-only";
      words.tabIndex = 0;
      words.spellcheck = false;
      words.setAttribute("role", "textbox");
      words.setAttribute("aria-label", hint);
      words.dataset.hint = hint;
      markBlank(words);
    }
    isDrawing.current = true;
    element.replaceChildren(made);
    fitCard(made);
    drawn.current = { template: card.template, look, text: card.text };
    // Undo may take the line he was in. Then he is in the first there is, and not in the shortcuts.
    if (focused) focusEnd(element.querySelector<HTMLElement>(`[data-slot="${focused}"]`) ?? element.querySelector<HTMLElement>("[data-slot][data-hint]"));
    isDrawing.current = false;
  };

  useLayoutEffect(() => {
    const element = host.current;
    if (!element) return;
    const isAsked = heard.current !== asked;
    heard.current = asked;
    const line = lineInHand(element);
    const now = drawn.current;
    if (line && now && !isAsked) {
      // Somebody else wrote on this one. The line he is in waits until he leaves it.
      // In another style the same name is another line, so then all of them wait.
      const others = now.template === card.template ? element.querySelectorAll<HTMLElement>("[data-slot]") : [];
      for (const other of others) {
        const slot = other.dataset.slot ?? "";
        const next = card.text[slot] ?? "";
        if (other === line || !isWords(slot) || now.text[slot] === next) continue;
        other.textContent = next || BLANK;
        markBlank(other);
        drawn.current = { ...now, text: { ...drawn.current?.text, [slot]: next } };
      }
      refit(element);
    } else if (now?.look !== look || JSON.stringify(now.text) !== JSON.stringify(card.text)) draw(element);
  });

  // Sizes are shares of the frame, so they hold when it grows. A card drawn out of sight has none yet.
  useEffect(() => {
    const element = host.current;
    if (!element || typeof ResizeObserver === "undefined") return undefined;
    const observer = new ResizeObserver(() => {
      const drawing = element.firstElementChild;
      if (drawing instanceof HTMLElement && drawing.dataset.fitted === undefined) fitCard(drawing);
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  if (!hints) return <div ref={host} className="live-card" aria-hidden="true" />;
  return (
    <div
      ref={host}
      className="live-card"
      data-editable=""
      onPointerDown={(event) => onPlace && dragWords(event, onPlace)}
      onFocus={() => !isDrawing.current && onTyping?.()}
      onInput={(event) => {
        const words = slotIn(event.target);
        const slot = words?.dataset.slot;
        if (!words || !slot) return;
        markBlank(words);
        const text = read(words);
        const now = drawn.current ?? { template: card.template, look, text: card.text };
        // The drawing already says this, so it stays, and so does the caret.
        drawn.current = { ...now, text: { ...now.text, [slot]: text } };
        refit(event.currentTarget);
        onWords?.(slot, text, now.text[slot] ?? "");
      }}
      onBlur={(event) => {
        if (isDrawing.current) return;
        // What waited for him to leave the line can be drawn now.
        setVisits((before) => before + 1);
        if (!event.currentTarget.contains(event.relatedTarget)) onLeave?.();
      }}
      onKeyDown={(event) => {
        if (event.nativeEvent.isComposing || !(event.target instanceof HTMLElement)) return;
        if (event.key !== "Escape" && (event.key !== "Enter" || event.shiftKey)) return;
        event.preventDefault();
        event.stopPropagation();
        event.target.blur();
      }}
    />
  );
}

/** The line that the caret is in. */
const lineInHand = (host: HTMLElement): HTMLElement | null => (host.contains(document.activeElement) ? slotIn(document.activeElement) : null);

function refit(host: HTMLElement): void {
  if (host.firstElementChild instanceof HTMLElement) fitCard(host.firstElementChild);
}

function markBlank(words: HTMLElement): void {
  if (read(words).trim()) delete words.dataset.blank;
  else words.dataset.blank = "";
}

function focusEnd(words: HTMLElement | null): void {
  if (!words) return;
  words.focus({ preventScroll: true });
  const selection = getSelection();
  selection?.selectAllChildren(words);
  selection?.collapseToEnd();
}

/** A press on the words types, and a pull moves them. They can't leave the frame, because 0 and 100 are its edges. */
function dragWords(down: ReactPointerEvent<HTMLElement>, onPlace: (slot: string, spot: Spot) => void): void {
  const words = slotIn(down.target);
  const slot = words?.dataset.slot;
  if (!words || !slot || words.dataset.moves === undefined || down.button !== 0 || words === document.activeElement) return;
  const frame = down.currentTarget.getBoundingClientRect();
  const box = words.getBoundingClientRect();
  const [spareX, spareY] = [frame.width - box.width, frame.height - box.height];
  const pull = (value: number): number => (Math.abs(value - 50) < PULL ? 50 : value);
  let spot: Spot | undefined;
  const move = (event: PointerEvent) => {
    const [dx, dy] = [event.clientX - down.clientX, event.clientY - down.clientY];
    if (!spot && Math.hypot(dx, dy) < DRAG_FROM) return;
    if (!spot) {
      getSelection()?.removeAllRanges();
      words.contentEditable = "false";
      words.dataset.held = "";
    }
    const along = (start: number, spare: number) => (spare > 1 ? pull(Math.min(100, Math.max(0, (start / spare) * 100))) : 50);
    spot = { x: along(box.left - frame.left + dx, spareX), y: along(box.top - frame.top + dy, spareY) };
    words.style.setProperty("--x", String(spot.x));
    words.style.setProperty("--y", String(spot.y));
  };
  const stop = (event: Event) => {
    window.removeEventListener("pointermove", move);
    window.removeEventListener("pointerup", stop);
    window.removeEventListener("pointercancel", stop);
    if (!spot) return;
    words.contentEditable = "plaintext-only";
    delete words.dataset.held;
    // The click that ends a drag is not a click on the words.
    window.addEventListener("click", swallow, { capture: true, once: true });
    window.setTimeout(() => window.removeEventListener("click", swallow, { capture: true }));
    if (event.type === "pointerup") onPlace(slot, spot);
  };
  window.addEventListener("pointermove", move);
  window.addEventListener("pointerup", stop);
  window.addEventListener("pointercancel", stop);
}

const swallow = (event: Event): void => {
  event.preventDefault();
  event.stopPropagation();
};
