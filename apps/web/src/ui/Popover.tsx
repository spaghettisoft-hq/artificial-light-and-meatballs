import { usePart, usePrimitive } from "@ui-sdk/react/primitive";
import { type ReactNode, type RefObject, useEffect, useLayoutEffect, useRef } from "react";
import { type Placement, place } from "./place";
import { menu, popover } from "./primitives";

type PopoverProps = Placement & {
  open: boolean;
  onClose: () => void;
  anchor: RefObject<HTMLElement | null>;
  label: string;
  role?: "dialog" | "menu" | "listbox";
  className?: string;
  onKeyDown?: (event: React.KeyboardEvent<HTMLDivElement>) => void;
  children: ReactNode;
};

/**
 * A small surface beside a control. It uses the browser's own popover, so Escape, a press outside,
 * the top layer and returning focus all come from the platform.
 */
export function Popover(props: PopoverProps) {
  const { open, onClose, anchor, label, role = "dialog", className = "", onKeyDown, children } = props;
  const { side = "bottom", align = "start", gap = 6 } = props;
  const surface = useRef<HTMLDivElement>(null);
  const handle = usePrimitive(role === "menu" ? menu : popover, { open, onOpenChange: (next) => !next && onClose() });

  useLayoutEffect(() => {
    const element = surface.current;
    if (!element || !open) return undefined;
    const reposition = () => {
      const rect = anchor.current?.getBoundingClientRect();
      if (rect) place(rect, element, { side, align, gap });
    };
    // The button that opened this belongs to it. Otherwise a press there shuts it, and on a phone
    // the click that follows opens it again.
    const button = anchor.current instanceof HTMLButtonElement ? anchor.current : null;
    if (button) {
      button.popoverTargetElement = element;
      button.popoverTargetAction = "show";
    }
    if (!element.matches(":popover-open")) element.showPopover();
    reposition();
    const first = element.querySelector<HTMLElement>("[data-autofocus], input, textarea, button, [tabindex='0']");
    (first ?? element).focus({ preventScroll: true });
    window.addEventListener("resize", reposition);
    window.visualViewport?.addEventListener("resize", reposition);
    window.addEventListener("scroll", reposition, true);
    // Something may arrive after it opened. It grows away from its anchor, and never off the screen.
    const observer = typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver(reposition);
    observer?.observe(element);
    return () => {
      observer?.disconnect();
      window.removeEventListener("resize", reposition);
      window.visualViewport?.removeEventListener("resize", reposition);
      window.removeEventListener("scroll", reposition, true);
      if (button) button.popoverTargetElement = null;
      if (element.matches(":popover-open")) element.hidePopover();
    };
  }, [open, anchor, side, align, gap]);

  useEffect(() => {
    const element = surface.current;
    const closed = (event: Event) => {
      if ("newState" in event && event.newState === "closed") onClose();
    };
    element?.addEventListener("toggle", closed);
    return () => element?.removeEventListener("toggle", closed);
  }, [onClose]);

  return usePart(
    handle,
    "content",
    {},
    {
      ref: surface,
      popover: "auto",
      role,
      "aria-label": label,
      tabIndex: -1,
      className: `popover ${className}`,
      // The keys belong to the items inside. This only listens as they bubble.
      onKeyDown,
      children: open && children,
    },
  );
}
