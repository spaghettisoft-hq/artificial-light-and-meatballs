import { useSyncExternalStore } from "react";

/** The exact spot inside a project. Changing rooms keeps it. */
export type Spot = {
  scene?: string;
  beat?: string;
  shot?: string;
  note?: string;
  cut?: string;
  f?: number;
  /** Seconds into the scene, or into the film when no scene is named. Only links have it. It becomes `f`. */
  t?: number;
  /** How a room shows itself, such as "outline" on the board. */
  view?: string;
  /** The scene whose card is up. `scene` goes along with the film as it plays, and a card stays. */
  card?: string;
  /** What is open over a room's list, such as "scene" when a card has grown into the stage. */
  open?: string;
};
/** A step within a project. `undefined` clears a part of the spot. */
export type Step = { [K in keyof Spot]?: Spot[K] | undefined };

export type Place =
  /** `item` is one thing on that page, such as a file in the library: /library/{item} */
  | { kind: "page"; page: string; item?: string }
  | { kind: "project"; id: string; room: string | null; at: Spot };

const SPOT_IDS = ["scene", "beat", "shot", "note", "cut", "view", "card", "open"] as const;
const LAST_KEY = "alm.place";
const OPEN_KEY = "alm.open";

export function parsePlace(href: string): Place {
  const url = new URL(href, "http://alm");
  const [first = "", id = "", room = "", item = ""] = url.pathname.split("/").filter(Boolean).map(decodeURIComponent);
  // The form other apps link with: /project/{id}/scene/{id}?t={seconds}. Products were called brands until December 2026.
  const linked = first === "project";
  if ((first !== "p" && !linked) || !id) return { kind: "page", page: first === "brands" ? "products" : first || "home", ...(id && { item: id }) };
  const at: Spot = {};
  for (const key of SPOT_IDS) {
    const value = url.searchParams.get(key);
    if (value) at[key] = value;
  }
  const frame = Number(url.searchParams.get("f") ?? "none");
  if (Number.isInteger(frame) && frame >= 0) at.f = frame;
  const seconds = Number.parseFloat(url.searchParams.get("t") ?? "");
  if (seconds >= 0 && Number.isFinite(seconds)) at.t = seconds;
  if (linked && room === "scene" && item) at.scene = item;
  return { kind: "project", id, room: linked ? null : room || null, at };
}

/** Every link in the app is a real URL. Clicks on them do not reload. */
export function hrefOf(place: Place): string {
  if (place.kind === "page") {
    if (place.page === "home") return "/";
    return `/${encodeURIComponent(place.page)}${place.item ? `/${encodeURIComponent(place.item)}` : ""}`;
  }
  const query = new URLSearchParams();
  for (const key of SPOT_IDS) if (place.at[key]) query.set(key, place.at[key]);
  if (place.at.f !== undefined) query.set("f", String(place.at.f));
  const path = `/p/${encodeURIComponent(place.id)}${place.room ? `/${encodeURIComponent(place.room)}` : ""}`;
  return query.size > 0 ? `${path}?${query}` : path;
}

export const projectHref = (id: string, at: Spot = {}, room: string | null = null): string =>
  hrefOf({ kind: "project", id, room, at });

const listeners = new Set<() => void>();
let current: Place = parsePlace(typeof location === "undefined" ? "/" : location.href);
/** Where the last step came from, for the way back. */
let before: Place | null = null;

/** Safari refuses more than 100 address changes in 30 seconds, and a held arrow key makes 30 a second. */
const WRITE_EVERY_MS = 400;
let lastWrite = 0;
let writing: ReturnType<typeof setTimeout> | undefined;

function writeAddress(): void {
  clearTimeout(writing);
  writing = undefined;
  lastWrite = performance.now();
  const href = hrefOf(current);
  if (href !== location.pathname + location.search) history.replaceState(null, "", href);
}

function arrive(place: Place = parsePlace(location.href)): void {
  current = place;
  try {
    localStorage.setItem(LAST_KEY, hrefOf(place));
  } catch {
    // Without storage the app opens on Home next time.
  }
  for (const notify of [...listeners]) notify();
}

let moved = false;
/** False until he goes anywhere, so a page can tell being opened from being passed through. */
export const hasMoved = (): boolean => moved;

const isElsewhere = (place: Place): boolean =>
  place.kind === "page" ? current.kind !== "page" || current.page !== place.page : current.kind !== "project" || current.id !== place.id || current.room !== place.room;

let load: (href: string) => boolean = () => false;
/** For moves to another room or page that the browser should make. It says whether it does. */
export function loadInstead(it: (href: string) => boolean): () => void {
  load = it;
  return () => (load = () => false);
}

/** `isHere` is for a move that something goes on after, such as a film that plays there. */
export function go(href: string, options: { replace?: boolean; isHere?: boolean } = {}): void {
  if (href === hrefOf(current)) return;
  if (!options.replace && !options.isHere && isElsewhere(parsePlace(href)) && load(href)) return;
  if (!options.replace) {
    moved = true;
    // The page being left keeps the exact spot it was at.
    if (writing !== undefined) writeAddress();
    history.pushState(null, "", href);
    before = current;
    arrive();
    return;
  }
  arrive(parsePlace(href));
  const wait = WRITE_EVERY_MS - (performance.now() - lastWrite);
  if (wait <= 0) writeAddress();
  else writing ??= setTimeout(writeAddress, wait);
}

export const here = (): Place => current;

/** The film he stepped here from, at the room and frame he left. */
export const filmBefore = (): Extract<Place, { kind: "project" }> | null => (before?.kind === "project" ? before : null);

/** One thing on a page, or the page itself. */
export const pageHref = (page: string, item?: string): string => hrefOf({ kind: "page", page, ...(item && { item }) });

/** The thing on this page that the URL names. */
export function usePageItem(): string | null {
  const place = usePlace();
  return place.kind === "page" ? (place.item ?? null) : null;
}

/** Where a step leads, for a link or for `go`. */
export function hrefTo(step: Step): string {
  if (current.kind !== "project") return hrefOf(current);
  const at = Object.fromEntries(Object.entries({ ...current.at, ...step }).filter(([, value]) => value !== undefined));
  return hrefOf({ ...current, at });
}

/** Moves within the project on screen without adding to the back button, such as a playhead. */
export function moveTo(step: Step): void {
  if (current.kind === "project") go(hrefTo(step), { replace: true });
}

/** Hears about every move, such as to another line. Returns the way to stop. */
export const onPlace = (notify: () => void): (() => void) => {
  listeners.add(notify);
  return () => listeners.delete(notify);
};

export function usePlace(): Place {
  return useSyncExternalStore(onPlace, here);
}

/** One plain fact about the spot, such as whether this card is the current one. Renders only when it changes. */
export function useSpot<T extends string | number | boolean | undefined>(select: (at: Spot) => T): T {
  return useSyncExternalStore(onPlace, () => select(current.kind === "project" ? current.at : {}));
}

/** Call once. A fresh launch on the plain address opens where the director was last. */
export function startRouter(): void {
  try {
    const fresh = sessionStorage.getItem(OPEN_KEY) === null;
    sessionStorage.setItem(OPEN_KEY, "1");
    const last = localStorage.getItem(LAST_KEY);
    if (fresh && last?.startsWith("/") && location.pathname + location.search === "/") history.replaceState(null, "", last);
  } catch {
    // Storage is off, so start at the address given.
  }
  arrive();
  window.addEventListener("popstate", () => {
    clearTimeout(writing);
    writing = undefined;
    before = null;
    arrive();
  });
  window.addEventListener("pagehide", writeAddress);
  document.addEventListener("click", (event) => {
    if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    const link = event.target instanceof Element ? event.target.closest("a") : null;
    if (!link || link.origin !== location.origin || link.target || link.hasAttribute("download")) return;
    if (/^\/(api|media)\//.test(link.pathname)) return;
    event.preventDefault();
    go(link.pathname + link.search);
  });
}
