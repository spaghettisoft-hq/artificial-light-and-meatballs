import { useCallback, useRef, useSyncExternalStore } from "react";
import { same, useStore } from "../store";
import { onNotes } from "./keep";

/** Reads anything from the film and from what he said about it, and renders again when the answer changes. */
export function useCards<T>(select: () => T): T {
  const store = useStore();
  const last = useRef<{ value: T } | null>(null);
  const subscribe = useCallback((listener: () => void) => {
    const stops = [store.subscribe(listener), onNotes(listener)];
    return () => stops.forEach((stop) => stop());
  }, [store]);
  const read = () => {
    const value = select();
    if (last.current && same(last.current.value, value)) return last.current.value;
    last.current = { value };
    return value;
  };
  return useSyncExternalStore(subscribe, read, read);
}
