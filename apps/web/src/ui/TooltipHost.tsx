import { useEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { KeyHint } from "./KeyHint";
import { place } from "./place";

const FIRST_DELAY_MS = 450;
const WARM_MS = 500;

/**
 * One tooltip for the whole app. Any element with data-tip gets it, so a hundred buttons cost
 * nothing. After the first one shows, the next is instant. aria-label names the control, so this
 * is only for eyes.
 */
export function TooltipHost() {
  const box = useRef<HTMLDivElement>(null);
  const [tip, setTip] = useState<{ text: string; keys: string | undefined } | null>(null);

  useEffect(() => {
    const element = box.current;
    if (!element || typeof element.showPopover !== "function") return undefined;
    let timer = 0;
    let warmUntil = 0;
    let current: HTMLElement | null = null;
    let wanted: HTMLElement | null = null;

    const hide = () => {
      window.clearTimeout(timer);
      if (current) warmUntil = performance.now() + WARM_MS;
      current = null;
      wanted = null;
      if (element.matches(":popover-open")) element.hidePopover();
    };
    const show = (target: HTMLElement) => {
      const { tip: text, tipKeys, tipSide } = target.dataset;
      if (!text || !target.isConnected) return;
      current = target;
      flushSync(() => setTip({ text, keys: tipKeys }));
      if (!element.matches(":popover-open")) element.showPopover();
      place(target.getBoundingClientRect(), element, {
        side: tipSide === "right" || tipSide === "top" ? tipSide : "bottom",
        align: "center",
        gap: 8,
      });
    };
    const over = (event: Event) => {
      if (event instanceof PointerEvent && event.pointerType === "touch") return;
      const target = event.target instanceof Element ? event.target.closest<HTMLElement>("[data-tip]") : null;
      if (target === wanted) return;
      const warm = performance.now() < warmUntil || current !== null;
      hide();
      wanted = target;
      if (!target) return;
      if (event.type === "focusin" && !target.matches(":focus-visible")) return;
      if (warm) show(target);
      else timer = window.setTimeout(() => show(target), FIRST_DELAY_MS);
    };

    document.addEventListener("pointerover", over);
    document.addEventListener("focusin", over);
    document.addEventListener("pointerdown", hide, true);
    document.addEventListener("keydown", hide, true);
    window.addEventListener("scroll", hide, true);
    return () => {
      hide();
      document.removeEventListener("pointerover", over);
      document.removeEventListener("focusin", over);
      document.removeEventListener("pointerdown", hide, true);
      document.removeEventListener("keydown", hide, true);
      window.removeEventListener("scroll", hide, true);
    };
  }, []);

  return (
    <div ref={box} popover="manual" className="tooltip" aria-hidden="true">
      {tip?.text}
      {tip?.keys && <KeyHint keys={tip.keys} />}
    </div>
  );
}
