import { usePart, usePrimitive } from "@ui-sdk/react/primitive";
import { useId, useLayoutEffect, useRef } from "react";
import { segmentedControl } from "./primitives";

type Option<T extends string> = { value: T; label: string };

type SegmentedControlProps<T extends string> = {
  label: string;
  value: T;
  options: readonly Option<T>[];
  onChange: (value: T) => void;
};

/** Picks one of a few. Real radio buttons underneath, so arrow keys and screen readers just work. */
export function SegmentedControl<T extends string>({ label, value, options, onChange }: SegmentedControlProps<T>) {
  const name = useId();
  const root = useRef<HTMLDivElement>(null);
  useMarker(root, value);
  const handle = usePrimitive(segmentedControl, {
    value,
    items: options,
    onValueChange: (next) => {
      const chosen = options.find((option) => option.value === next);
      if (chosen) onChange(chosen.value);
    },
  });
  const children = (
    <>
      <span className="segmented-marker" data-marker="" aria-hidden="true" />
      {options.map((option) => (
        <label key={option.value} data-current={option.value === value ? "" : undefined}>
          <input
            type="radio"
            name={name}
            value={option.value}
            checked={option.value === value}
            onChange={() => onChange(option.value)}
          />
          {option.label}
        </label>
      ))}
    </>
  );
  return usePart(handle, "root", {}, { ref: root, role: "radiogroup", "aria-label": label, className: "segmented", children });
}

/**
 * Slides the [data-marker] child under whichever child has [data-current]. The first placement is
 * instant. Resizes re-place it without a slide.
 */
export function useMarker(root: React.RefObject<HTMLElement | null>, value: string): void {
  const placed = useRef(false);
  useLayoutEffect(() => {
    const element = root.current;
    const marker = element?.querySelector<HTMLElement>("[data-marker]");
    if (!element || !marker) return undefined;
    const move = (slide: boolean) => {
      const current = element.querySelector<HTMLElement>("[data-current]");
      marker.style.opacity = current ? "1" : "0";
      if (!current) return;
      marker.style.transition = slide ? "transform var(--glide)" : "none";
      marker.style.transform = `translate(${current.offsetLeft}px, ${current.offsetTop}px)`;
      marker.style.width = `${current.offsetWidth}px`;
      marker.style.height = `${current.offsetHeight}px`;
    };
    move(placed.current);
    placed.current = true;
    if (typeof ResizeObserver === "undefined") return undefined;
    let first = true;
    const observer = new ResizeObserver(() => {
      if (!first) move(false);
      first = false;
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [root, value]);
}
