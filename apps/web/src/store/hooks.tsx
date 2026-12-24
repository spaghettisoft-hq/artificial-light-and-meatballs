import { createContext, type ReactNode, use, useRef, useSyncExternalStore } from "react";
import type { EntityOf, Kind } from "../protocol";
import { same } from "./same";
import type { HeldEdit, Store } from "./store";
import type { Incoming } from "./uploads";

const StoreContext = createContext<Store | null>(null);

export function StoreProvider({ store, children }: { store: Store; children: ReactNode }) {
  return <StoreContext value={store}>{children}</StoreContext>;
}

export function useStore(): Store {
  const store = use(StoreContext);
  if (!store) throw new Error("useStore needs a StoreProvider above it.");
  return store;
}

/**
 * Reads anything from the store and renders again only when the answer changes. Return entities,
 * plain values, or arrays and objects of them.
 *
 *   const open = useSelect((store) => store.list("scene", id).filter((s) => s.data.status === "open").length);
 *
 * Something built fresh each time, such as a summary of a film, needs `same`, which looks all the
 * way down.
 *
 *   const needs = useSelect(needsOf, same);
 */
export function useSelect<T>(select: (store: Store) => T, isEqual: (a: T, b: T) => boolean = alike): T {
  const store = useStore();
  const last = useRef<{ value: T } | null>(null);
  const read = () => {
    const value = select(store);
    if (last.current && isEqual(last.current.value, value)) return last.current.value;
    last.current = { value };
    return value;
  };
  return useSyncExternalStore(store.subscribe, read, read);
}

export function useEntity<K extends Kind>(kind: K, id: string | null | undefined): EntityOf<K> | undefined {
  return useSelect((store) => store.get(kind, id));
}

/** Every live project, most recently touched first. */
export function useProjects(): EntityOf<"project">[] {
  return useSelect((store) =>
    store
      .list("project")
      .filter(({ data }) => !data.archived)
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || b.id.localeCompare(a.id)),
  );
}

/** Only the order. A list that maps over this does not render again when a scene's text changes. */
export function useSceneIds(projectId: string): string[] {
  return useSelect((store) => store.list("scene", projectId).map((scene) => scene.id));
}

export function useBeats(projectId: string, sceneId?: string): EntityOf<"beat">[] {
  return useSelect((store) => {
    const beats = store.list("beat", projectId);
    return sceneId === undefined ? beats : beats.filter((beat) => beat.data.sceneId === sceneId);
  });
}

/** Files on their way in, newest first. */
export function useIncoming(): readonly Incoming[] {
  const { uploads } = useStore();
  return useSyncExternalStore(uploads.subscribe, uploads.incoming, uploads.incoming);
}

/** A collision on one field, if there is one. Compares by value, since typing updates it in place. */
export function useHeldEdit(id: string, field: string): HeldEdit | null {
  return useSelect((store) => store.heldEdit(id, field), same);
}

function alike(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (Array.isArray(a) && Array.isArray(b)) {
    return a.length === b.length && a.every((item, index) => Object.is(item, b[index]));
  }
  if (!isPlain(a) || !isPlain(b)) return false;
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every((key) => Object.is(a[key], b[key]));
}

const isPlain = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && Object.getPrototypeOf(value) === Object.prototype;
