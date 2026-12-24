import { useSyncExternalStore } from "react";

const query = () => matchMedia("(prefers-reduced-motion: reduce)");

export function prefersReducedMotion(): boolean {
  return query().matches;
}

export function useReducedMotion(): boolean {
  return useSyncExternalStore((notify) => {
    const media = query();
    media.addEventListener("change", notify);
    return () => media.removeEventListener("change", notify);
  }, prefersReducedMotion);
}
